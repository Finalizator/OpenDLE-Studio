# OpenDLE: Studio — Development Guide

OpenDLE: Studio is an experimental, source-available, browser-native game engine
and visual editor inspired
by GZDoom's moddability, Construct 3's editor workflow and GDevelop's
condition/action scripting.

OpenDLE is the short engine name; OpenDLE: Studio is the product name.
Source inspection, private modifications and voluntary contributions are
permitted under the [custom commercial license](./LICENSE), not an open-source
license. Commercial game royalties and source-redistribution restrictions apply.

**This is a runnable foundation, not a complete Doom II-compatible engine.**
The first-person preview uses a Three.js sector renderer with WebGPU preferred
and WebGL 2 fallback, not
GZDoom or a WebAssembly port. Classic WAD geometry and referenced visual assets
are imported; Doom gameplay compatibility is not. No commercial game data is
included. The local `Projects/freedoom2.wad` is user-supplied and ignored by Git.

## Compatibility target

The product goal is **one-way, full GZDoom game import into OpenDLE**, not just
asset extraction or classic Doom map support. GZDoom-authored games should retain
their behavior and presentation after import while becoming editable and
extendable with OpenDLE's own tools and functionality. OpenDLE-authored changes
do **not** have to export back to GZDoom or remain runnable in GZDoom.

This target includes UDMF maps, resource packages and load order, custom actors,
ZScript/DECORATE/ACS behavior, map specials, audio, and custom HUD definitions,
including SBARINFO and ZScript status bars. Classic status-bar reconstruction is
an initial importer, not the limit of HUD support. Imported HUD behavior must
ultimately be represented by editable layout, animation and scripting rather
than a flattened screenshot or a replacement generic HUD.

**Target is not current capability.** Statements below that a feature is
unsupported describe implementation gaps, not exclusions from product scope.
Full compatibility has not been implemented or verified. Import diagnostics must
continue to identify behavior that cannot yet be reproduced; a partial import
must not be described as a faithful playable conversion.

The chosen implementation direction is **native OpenDLE compatibility**, not an
embedded GZDoom player. Importers and compatible runtime semantics must integrate
with OpenDLE's editable world, HUD and scripting systems. Preserved source data
is provenance, not a substitute for executing or translating its behavior.

## Run locally

On first editor launch, read the complete license and choose **I accept the
license** to continue. Acceptance of the exact document is saved locally in that
browser; clearing browser storage or changing the local license text prompts
again. Declining leaves the editor hidden and attempts to close the tab; if the
browser blocks tab closing, a closed-editor message remains. The shared local
server is not stopped. This browser startup prompt is not the planned online
license-update service, does not collect identity or send an acceptance record,
and does not gate external MCP/API clients.

### Engine version

Edit the root `version.ini` file:

```ini
[engine]
version=0.1.0
```

Use Semantic Versioning, for example `0.2.0` or `0.2.0-beta.1`. Open **Menu → About**
to read the current file; no server restart is required after editing. The health
API and new MCP requests also read the current value. A missing or invalid file
fails startup explicitly and produces an explicit error if changed while running.
This is the engine's displayed version, not the saved-project revision or the
npm package release version in `package.json`.

### Game version, and what an export ships

A build is two things at once — the engine that runs it and the game itself — so an exported game
writes **both** numbers into its `version.ini`, and a bug report can name each:

```ini
[engine]
e_version=0.4.87
[game]
g_version=1.0.0
```

The game's number is `project.gameVersion` (`shared/project.js`: `DEFAULT_GAME_VERSION` `0.1.0`,
SemVer only, optional so an older project still validates). Set it from **Export playable app →
Game version**; it is saved with the project, so the next export carries it. It also becomes the
bundled app's `package.json` version and `build.json`'s `project.version`, while `engine.version` and
the zip name stay keyed on the studio build that produced the folder.

`server/version.js` reads either shape: the author's file (`[engine] version=`, still what the studio
and its health API read) and the build's (`e_version` + `[game] g_version`), so the same reader
identifies an exported folder. Unknown sections or a key in the wrong section are refused by name
rather than ignored — a version file is exactly the place where a silent typo costs a support
round-trip.

### Stored projects and reopening the last one

The studio reopens the project that was open when it last ran. Projects are stored
under `data/`, one folder each, with a small list beside them:

| path | contents |
| --- | --- |
| `data/projects.json` | stored projects and the `active` one the studio reopens |
| `data/projects/<id>/project.json` | one stored project: the document, with a `file` where an asset's bytes were |
| `data/projects/<id>/assets/*` | that project's models, images, sounds, music and fonts |
| `data/projects/<id>/superseded-rev<rev>.json` | a copy a conflicting save replaced, kept so nothing is lost |
| `data/projects/<id>.json` | the single file older installations wrote (split into a folder on start) |
| `data/project.json` | the single project file of an older installation (split into a folder on start) |
| `data/uploads/` | payloads uploaded before the project that names them exists; cleared at start |

The `<id>` is a file-safe slug of the project title (`Imported WAD game` →
`imported-wad-game`), so an installation that still has the old single
`data/project.json` keeps it as the first entry rather than moving or losing it.

**A project is a folder, not one file.** Everything that is not the document — 2218 sprites,
textures, flats, sounds and music in the Doom 2 import — lives in `assets/`, one file per unique
payload, named after the asset and a hash of its bytes (`assets/pistol-fire-d118cfa3.wav`).
`server/project-folder.js` is the only place that knows the difference: it splits a project into
the document and its files on the way to disk, and puts the bytes back as the data URLs the
renderer, the audio player and a portable build all expect on the way in. A save writes only the
payloads it has not written before (the hash is in the name) and removes the files nothing names,
so replacing one texture does not double the folder. Identical bytes are one file, which is what a
route's repeated sound or a texture used twice should be.
Actor and campaign sections change on save. On disk these are content-addressed too
(`actors-<hash>.json`, `game-<hash>.json`); the main document names the exact versions it uses.
New sections are written before replacing `project.json`, so a failed document write cannot
mix new campaign data into the previous saved map. Older `actors.json`/`game.json` sections
remain readable; exported zips retain those simple names.

The store stages a new index without mutating its live state. If writing the index fails, it
restores the previous project document; obsolete assets, legacy files and the temporary source
are removed only after both writes succeed. Cleanup failures report a **saved, cleanup failed**
warning, not a misleading save failure. Invalid indexes, missing active files and invalid
revisions are explicit errors, never a silent fallback to a blank or old seed project.
These guarantees cover ordinary write failures on a single running service; they are not a
power-loss-durable database or coordination between two server processes sharing one data folder.

**A save carries the document, never the bytes.** The editor uploads a payload the server does not
hold yet as its own streamed body (`POST /api/project/assets`, content-addressed, one file), keeps
the `file` that answers, and posts the document with `file` where `src` was. The server puts the
bytes back before it validates and packs, so nothing downstream changes. Before this, every save
`JSON.stringify`-ed every asset into one body: a project holding a 216 MB model built a 420 MB
string and a 289 MB request, which the service refused as too large (`Request is too large`) — and
because automatic save runs after every edit, that cost was paid on each one, which is what took
the renderer down when an object was dragged twice. A document that names a file the project folder
no longer holds is refused with `409` and the editor uploads the payload again from the bytes it
still has. A payload uploaded before its project exists waits under `data/uploads/`, which the next
start clears.

The old one-file format is still read, so an installation that predates this is not stranded: the
store splits it into a folder and retires `projects/<id>.json` at start-up, not at the next save.
`ProjectStore.migrateStoredProjects()` walks the list once per start and converts every project
that still keeps its payloads inline, so a 69 MiB `data/project.json` written by an older build
becomes a 2.8 MiB document beside 703 asset files the first time the studio opens. A folder
document is left alone, which makes this idempotent, and a read-only data folder only warns — the
project stays readable and the next start tries again. The old single file is deleted only after
the folder names every asset file it holds, so a half-written folder cannot take the last complete
copy with it. A single-file document the list does not mention is not touched: nothing knows whose
it is.

**A saved project is self-contained.** Everything the project needs to load and play is in its
folder: every asset payload is in `assets/` (and a `src` that is a URL or a `blob:` is refused by
validation, so an asset cannot point elsewhere), and the audited Doom 2 import contains no
absolute path, no URL and no file name anywhere in its document — the WAD it was imported from is
never read again. `test/project-folder.test.js` pins that: no external reference survives the
split, every payload is in exactly one place, and an asset that is not embedded is rejected. What
a folder does not contain is the engine itself — `shared/`, `public/`, three.js and Rapier — which
is what **Export playable app** packages.
Opening a saved studio therefore never rewrites anything; the list is written on
the first save, import or switch.

Anything that replaces the whole document — **Import WAD + assets**, **Quick
import game**, a package import, **Open project** — is stored **immediately** in a
temporary slot (`data/projects/temporary/project.json`, listed as `temporary`) and becomes
the active project, so the next start opens it instead of whatever was saved
previously even if the user never pressed Save. There is only one temporary slot:
importing another game (or reimporting the same one) replaces it instead of
piling up an entry per import, and the status badge reads **Temporary** while the
open project lives there.

**Save**, or the first automatic save after editing, promotes the temporary project into a real one under its title
(`imported-wad-game`), removes the temporary file and reports the new id, after
which a later import cannot overwrite it. A document that never had a file of its
own (**New project**, **Restore local draft**) is stored by the first automatic or manual save the
same way. A new document or promoted import never overwrites a same-title saved project:
collisions receive a numbered id (`imported-wad-game-2`) and the menu disambiguates matching
titles with their ids. Saving an already-bound project still updates that project.
**Menu → Stored project** lists everything and switches between them;
switching saves pending edits before opening the next project, and the browser draft is kept
under the project id it came from, so a draft is never restored into a different
project. Save requests carry both `projectId` and `revision`; the HTTP API rejects missing
identity or a stale project/revision pair. The temporary slot keeps a revision watermark
through promotion, so a stale tab cannot overwrite a later import at a reused revision.

**When something else saved first.** One project can have two writers — a second window, the
MCP client, an agent talking to the same service — and the save request carries the revision
it started from, so the service can tell. A stale revision is not a dead end and not a
dialog: the editor retries with `replaceStale`, its own edits win, and the copy they replace
is written beside the project as `superseded-rev<revision>.json` before the new document
lands. That file is a complete, openable project document, and a `.files` manifest beside it
names the asset and section files it needs so a later save cannot collect them; the newest
three are kept so two windows cannot fill the disk. The status line says when it happened and
where the replaced copy is. A save aimed at a project that is no longer the open one is a
different answer — `inactive-project`, refused even with `replaceStale` — because writing it
would put one project's document in another one's folder.

The editor permits only one save/open request at a time. Edits autosave to the local
project folder after one idle second; live geometry drags are saved after they finish.
New/Open/import/Restore also save the previous document before replacing it.
Responses for a document since replaced are not rebound to the new document, and edits
made while a save is in flight trigger another save using the returned revision.
Undo/redo across imports restores the
document's own binding. A recovery draft for another project is detached rather than bound
to the currently saved project.

Small browser drafts store data and identity together in one localStorage write; older
two-key drafts remain readable. Large campaigns still skip browser draft backup, but no
longer erase a previous draft when doing so. Browser backup is secondary: automatic
and manual saves write the complete project and its assets to disk without the
localStorage size limit. Save errors remain explicit and leave the document dirty. Save can
retry, and Export can keep a separate backup. Browser tabs retain an unload warning until
saving finishes; unlike the native Studio window, a browser cannot await an asynchronous save
during unload.

**Closing never traps the editor.** The native window's close saves first; if that save cannot
land — a full disk, a service that stopped answering, a document that is still dirty — the
window offers **Keep editing** or **Close without saving** instead of refusing to close, and the
unsaved edits stay in the browser draft, which the next start offers back.

The decision is bounded on both sides ([server/close-guard.js](./server/close-guard.js)): the page
answers `opendleSaveBeforeClose` within 20 s (`CLOSE_SAVE_DEADLINE_MS`, returning `false` if the
save has not settled), and the shell gives up waiting at 25 s. A save that never settles — the case
that used to make the window impossible to close, because the guard flag only cleared when the save
did — now ends in the same honest offer. **Close without saving** calls `window.destroy()`, which
skips unload handlers on purpose: a renderer that cannot answer must not keep the window alive.
Repeating the offer, cancelling it and trying again all work, and `test/close-guard.test.js` plus
`npm run automation:close` cover both layers.

Studio requires Node.js 22.12 or newer and npm (the desktop runtime's minimum).
Portable exported games still require Node.js 22+ and do not bundle Electron.

On Linux/macOS, run the executable [launch.sh](./launch.sh) (choose **Run as
program** in your file manager, or use the terminal). It changes to the engine
directory, installs locked dependencies if `node_modules` or the Electron package is absent, reads
`.env`, starts the local editor/API/MCP service, waits for readiness and opens
**OpenDLE: Studio in a standalone app window**, without tabs or an address bar.
`npm start` uses the same launcher on every supported desktop platform.
Keep its terminal open; Ctrl+C stops the server it started. Closing the window
does not stop the API/MCP service.

```sh
./launch.sh
# Equivalent after dependency setup:
npm start
# Explicitly use your normal system browser instead:
./launch.sh --browser
# Headless / don't open a browser:
./launch.sh --no-browser
# npm passes either option through, for example:
npm start -- --no-browser
# A different port (also configurable in .env):
PORT=3001 ./launch.sh
```

On Windows, double-click [launch.bat](./launch.bat) from the full engine checkout,
or run it from Command Prompt/PowerShell (`.\launch.bat`). It changes to its own
directory, including paths containing spaces, and checks for Node.js 22.12+ and npm.
If either is unavailable, it installs Node.js LTS using `winget`'s
`OpenJS.NodeJS.LTS` package, accepting the package/source agreements; Windows may
request administrator approval. If `winget` is absent or installation fails, the
launcher reports the problem and directs the user to install Node.js LTS with npm
from [nodejs.org](https://nodejs.org/). It never continues after failed setup.
Missing project dependencies trigger `npm ci` using the lockfile. Electron fetches
its desktop binary on first use, just as on Linux/macOS. Subsequent launches reuse
installed dependencies. The batch launcher passes `.env` and all arguments through
to the shared Node launcher; `.\launch.bat --browser` and
`.\launch.bat --no-browser` select browser and service-only modes. Errors remain
visible before the terminal closes. Keep the terminal open while using Studio;
Ctrl+C stops the service. Close any existing server before relaunching on Windows.

On Linux, launching again **restarts** the existing OpenDLE server: the launcher
identifies the listening PID and verifies it is Node running this workspace's
server entry point before sending SIGTERM. It waits for shutdown, starts the
updated backend, checks readiness, then opens the exact editor URL in its
Studio window. Unrelated listeners are never terminated; ambiguous ownership
or a server that will not stop is an explicit error (no forced kill). Legacy
instances with authenticated health endpoints are supported through the same
process verification. Save/export edits before refreshing after a restart.
Automatic legacy-process restart currently requires Linux; on other platforms
stop the old server manually. Missing Node/npm, startup failure or a failed
window opener is reported explicitly. Window-opening failure does not stop a healthy service;
its URL can be opened manually, or `--browser` explicitly requests a normal browser.
There is no silent fallback to a tab. DeepSeek still requires your `.env` API key; the
launcher does not download game data or enable third-party requests.

If **Local package library** reports a missing `/api/packages` endpoint or an
older backend, save/export your edits, run `./launch.sh` again, and refresh the
editor. Refreshing alone updates browser files but does not reload Node's server
routes. `npm start` uses the same checked restart as the launcher;
`npm run serve` starts only the server and never restarts an existing process.

The launcher and **Open Studio window** use `server/studio-launcher.js` to start
the Electron dependency through `scripts/studio-desktop.js` and `server/studio-window.js`. Electron downloads its
binary on first use; subsequent launches use the local copy. No personal-browser
installation is required. The native window has the Studio title/icon, a
1440-by-960 initial size, no application menu, and the `org.opendle.Studio` Linux
desktop identity (Wayland/X11). Renderer Node integration is disabled; context isolation,
web security and the Chromium sandbox remain enabled. No privileged preload
bridge is exposed to project code. Remote navigation stays outside the desktop
shell, and only local editor interaction permissions are granted.
Immediate nonzero runtime exits are reported, not treated as an opened window.
Existing Studio windows are focused rather than reloaded on relaunch, preserving
unsaved edits. Closing a window first commits its focused input/live transform and
waits for all pending edits to save. Save failures keep the window open with an
explicit error so the author can retry or export. This handshake uses only a
renderer save function; it exposes no Node or filesystem bridge.

Studio uses its own persistent Electron profile, keeping it separate from personal
tabs, extensions and browser settings. Its default location is:

- Linux: `${XDG_CONFIG_HOME:-~/.config}/OpenDLE/Studio`
- macOS: `~/Library/Application Support/OpenDLE/Studio`
- Windows: `%LOCALAPPDATA%/OpenDLE/Studio`

`OPENDLE_STUDIO_PROFILE` overrides that path. Keep it stable to retain preferences,
license acceptance and small unsaved drafts. Existing projects on disk remain the
same; regular-browser localStorage and license acceptance are **not** migrated.
Save/export edits before switching profiles. No service worker caches editor code.

**Open Studio window** asks to save changes before opening the same saved project
in the app profile. It uses authenticated `POST /api/open-window`, never an arbitrary
URL supplied by a caller. The existing **Open in system browser** button and
`--browser` retain explicit tab-based launch through `POST /api/open-browser`.
Both routes share a busy guard and local host/origin checks.
The normal-browser helper tries Linux `xdg-open`, then `gio open`, then available
Brave/Firefox/Chrome/Chromium commands. OS opener failures include the URL and
desktop-association guidance. `OPENDLE_NO_BROWSER=1` suppresses all automatic
window launch, like `--no-browser`.

Exported games still use installed Chromium app windows with explicit default-browser
fallback, without the desktop dependency. `OPENDLE_BROWSER` applies to those game
launchers, not to the Studio desktop shell. The shared discovery implementation
remains in `server/browser.js`, re-exported by `server/export-launcher.js`.

Manual equivalent:

```sh
npm ci
npm run serve
```

Open <http://127.0.0.1:3000>. The server binds only to `127.0.0.1`. No separate
frontend build is needed: the browser runs native JavaScript modules.

```sh
npm run check
npm test
# Optional: checks every map in your local Projects/freedoom2.wad
npm run test:freedoom
```

Most tests use generated map/image data and mocked provider responses. Optional
Freedoom tests run when your local WAD is present and otherwise skip. No API key,
provider credits or network access are required for tests.

## What works

- **Visual scripting scopes:** every behaviour is an editable event. Rules are
  authored in two explicit scopes — **game/engine-wide** rules and **object-local**
  rules (`ownerId` for one instance, `forEachType` for a whole object type) — while
  both execute in one deterministic top-to-bottom order. Object script sheets
  enforce that they only contain object rules. See
  [Docs/visual-scripting.md](Docs/visual-scripting.md) for the model, phases,
  patterns and the complete generated condition/action catalogue.
  Entry/damage samplers are condition- and instance-scoped, remain current through
  AND/OR short-circuits, and area entries survive game saves. Area overlaps use live
  object height; distance comparisons use the live player. Shoot-linedef events
  receive buffered next-tick pulses from scripted and automatic weapons. Root
  owner/type edits propagate to sub-events, reusable scene trees validate before
  placement, and zone references participate in deletion/rewrite protection.

- **Construct-inspired workspace:** compact neutral-gray panels, Properties
  on the left, Menu and document tabs across the top, a searchable Project
  tree and a single world-layer object list on the right, and a persistent
  Asset Browser below the editing surface. Asset categories, search and an
  Expand/Restore button keep materials available while editing. The UI is an original implementation, not copied
  Construct software, assets or branding. Every panel edge is a draggable
  separator: drag the gutters beside Properties or the Project tree, or the one
  above the Asset Browser, or use the arrow keys on a focused separator
  (Shift for bigger steps). Double-click, Enter or Home restores that panel's
  default size. Sizes live in `opendle-layout` in this browser's storage and are
  clamped so the editor keeps a usable width; they are per browser, not per
  project. Panels dock rather than float: they are not freely rearrangeable
  windows, and additional editable layers are not implemented.
- **World editor:** draw rectangular rooms, place objects, move vertices and
  objects with live visual feedback, edit wall colors/heights/collision, edit
  spawn position/angle, zoom, pan, snap to grid, fit to scene and undo/redo.
- **Quake-family maps import — source and compiled.** `Import map` reads id Tech source text
  (`shared/idtech-map.js`) or a compiled `.bsp` (`shared/bsp.js`), either as a new project or as one
  more layout, and reports what it read. The file picker alone could not find a folder of maps — it
  filters — so `server/local-maps.js` walks `Projects/` (recursively, archives only when they hold a
  `.map` or `.bsp`) and the "From the Projects folder…" dialog lists every file with a verdict and an
  import button. `/api/wads` is recursive for the same reason: a mod keeps WADs in a subfolder.
- **A compiled map becomes brushes.** Quake 1 and Half-Life (BSP 29/30) keep the world only in the
  BSP tree, so a solid leaf's volume is the intersection of the node planes on the path to it: the
  walk carries half-spaces, and each solid *tree position* — not each leaf — becomes one brush, which
  is what makes a wall a wall. Solid space is never subdivided for drawing, so one solid leaf is
  reached by hundreds of paths and each is a different piece of the level. Quake 2 and Quake 3
  (38/46/47, files starting `IBSP`) carry an explicit brush lump, read directly from outward planes.
  Corners are found by intersecting triples of planes and kept within `CORNER_TOLERANCE` (0.01 unit):
  the file's planes are floats, and demanding more precision threw away nine brushes in ten of a real
  map. Each face is then emitted *from its own plane*, never from three corner points, so a brush's
  geometry is the file's numbers and not a rounding of them. Texture names come from the miptex
  directory (Quake, Half-Life) or the shader lump (Quake 3).
- **A compiled map's artwork comes with it** (`server/bsp-textures.js`). A project holds PNG data
  URLs and nothing else, so every format is decoded to pixels and written back out as one. Quake and
  Half-Life embed their textures in the map as 8-bit images indexed into a palette that is *not* in
  the file: `halflife.wad`'s `gfx/palette.lmp` or a bare `palette.lmp` is looked for beside the map
  and under `Projects/`, cached per folder, and its absence is reported by name rather than guessed
  at with another game's colours. Quake 2 and Quake 3 keep their pictures in the `.pk3` beside the
  map (`textures/<shader>.tga|jpg|png`), matched case-insensitively against the archive's own list;
  TGA (uncompressed and RLE) and JPEG are decoded here, PNG travels as it is. Each texture becomes an
  asset whose id is a hash of its name, so importing the same map twice does not duplicate anything,
  and the faces that named it are pointed at it — a face keeps `textureName` for display and gains
  `texture` for the picture.
- **A texture the map does not carry is looked for under `Projects/`.** A compiled map names far more
  materials than it ships: a Quake 3 map carries only what its mapper added — the rest of its shaders
  are stock `baseq3` art in `pak0.pk3` — and a Half-Life map usually *references* `halflife.wad`
  instead of embedding its textures. `textureSources()` walks `Projects/` for archives (`.pk3`, `.zip`,
  and the `.pke`/`.pk7` spellings) and WAD3 files, `pak<number>` archives first because that is the
  name every Quake 2/3 game uses for its stock art, and `archiveTextures`/`wadTextures` fall back to
  them after the map's own archive and its own miptex directory. Archive *indexes* are cached per file
  with an mtime+size stamp; the folder walk is not cached, so a file dropped in and imported again is
  seen immediately. Each source is named in the import report ("3 textures from pak0.pk3").
  The practical instruction is the same in both games — put the file the map references anywhere
  under `Projects/` and import the map again:
  - **Half-Life**: copy `valve/halflife.wad` from your game install to `Projects/`
    (e.g. `Projects/Maps/HL/halflife.wad`). It carries the palette (`gfx/palette.lmp`) *and* the
    textures the map only references, so one file fixes both.
  - **Quake 3**: copy `baseq3/pak0.pk3` (and `pak1..pak8` if you have them) to `Projects/`.
  - **Quake 2**: the same, but Quake 2 ships `.pak` files that are not zips — only `.pk3`/`.zip` are
    read, so a Quake 2 texture archive has to be zipped first.
  Textures that are still missing are counted in the report, and their faces keep the renderer's own
  fallback material rather than a guessed picture.
- **Every model becomes brushes.** A compiled map's brush entities are separate models: Half-Life
  gives each door, platform and breakable wall one, and Quake 3 gives each `func_*` a range of the
  brush lump. They import onto the entity that names them (`"model" "*3"`), keeping the entity's
  properties and naming the brushes after its classname. A `trigger_*` or `func_illusionary` model is
  a *volume*, not a wall — the compiler stores it exactly like a door and the game is what refuses to
  let anything stand in it — so those keep their entity and import no brushes.
- **A brush level is drawn merged, and it is drawn at all.** The 3D view used to build one mesh per
  face, one wireframe per brush and one sphere per corner — fine for a hand-drawn room, impossible for
  a compiled map: `map-13hell.pk3` is 5702 brushes and 21 772 visible faces, and the result was a
  hundred thousand objects that never reached a first frame. `shared/brush-batch.js` merges every
  face into one buffer per texture and every edge into one line (9 drawables for that level, 73 690
  triangles), and a click is resolved through the triangle the ray hit, exactly as the world's
  walls and sectors already were. Corner handles exist only for the selected brush (or the first 64
  when nothing is selected). Two things also had to change around it: brush geometry is built when
  the view *opens* rather than after the first edit — a document made of nothing but brushes opened
  on an empty scene — and `fit()` frames a brush level by its bounding sphere from outside, because
  the room-fitting pass pulled the camera in until it stood inside a wall.
- **Brush levels collide.** `collisionMesh` adds every brush's faces to the static trimesh, so a level
  with no sectors is walkable: the solid leaf you stand on is a floor. Brushes are static, so they
  are never in the movable collider, and the stand-in ground plane appears only when a project has
  neither sectors nor brushes.
- **A brush blocks the game, not just the player.** Collision alone left everything the *game*
  decides passing through: a monster saw, walked and shot through brush walls, and missiles flew
  through them, because `geometryDistance` — the one trace behind sight, monster steps, hitscan and
  projectiles — knew only about sector walls, floors and ceilings. `brushVolumes` (in
  `shared/brushes.js`) turns a level's brushes into convex volumes — outward half-spaces plus a
  bounding box — `createRuntime` keeps them as `state.brushTrace`, and `shared/trace-grid.js`
  buckets them by footprint beside the walls, so a trace tests only the brushes in the cells it
  crosses. `volumeDistance` in `shared/brush-trace.js` clips the ray against every half-space at
  once. It imports nothing on purpose: `combat.js` sits inside an import cycle through `project.js`
  (`combat → trace-grid` is safe, `combat → brushes → project` is not), which is why the geometry
  builder is not in the same module. A trace that *starts* inside a brush answers nothing rather
  than zero, so a thing embedded in a wall can still see, shoot and step out.
- **A passthrough brush is the mapper's exception.** The brush menu's *Solid: blocks movement, shots
  and sight* toggle sets `brush.passable`. Such a brush is skipped by `brushVolumes` (nothing sees,
  walks or shoots through it) and by `collisionMesh` (the player passes too), while still being
  drawn and selectable — the "decorative, non-solid" object a TrenchBroom mapper expects.
- **A brush can be invisible and still be a wall.** The brush menu's *Invisible in game: not drawn,
  still solid* toggle (and the *Visibility* section of the Brush inspector) sets
  `brush.visible = false`. It is the exact opposite of the passthrough toggle: `brushVolumes` and
  `collisionMesh` never ask the flag, so the player still stands on it and a monster still cannot
  see, walk or shoot through it, while `batchBrushes`, the preview renderer and the world bake skip
  it, so nothing is drawn in play. A compiled map's `clip` brushes arrive with the same flag
  (`shared/bsp.js`), which is why the readers already existed. Two consequences are deliberate: the
  plan draws such a brush as a dashed, unfilled outline and keeps it selectable — otherwise turning
  one invisible would lose it for good, since neither the 3D view nor the game draws it — and
  merging only produces an invisible brush when every part was invisible; one drawn part makes the
  union drawn. Hiding is a set action, like Lock: it applies to every selected brush.
- **3D scene editor:** switch between 2D and 3D on the Layout toolbar.
  Fly freely, select rendered objects/walls/sectors or vertex markers, edit
  Properties, drag colored transform handles, place objects and draw rooms.
  Both views edit the same project and share undo/redo and save/export.
  Drag textures or flats from the Asset Browser straight onto wall sides and
  floor/ceiling surfaces, drag sprite or model assets onto objects to assign
  them, and drag objects from the object list onto the floor. Dropping a model
  onto empty space, a wall or a floor places a new **decoration** object that
  already carries it, selected and ready to retype in Properties. Transform handles
  and floors/ceilings follow the pointer while you drag: geometry, the selection
  box and the gizmo update every frame, and the whole drag is a single undo step.
  Cancelled, rejected or empty drags leave both the undo stack and the redo branch intact;
  history is recorded only when the drag is accepted. Undo/redo during a drag first cancels it.
  A drag edits **one working copy of the project for the whole drag**: `liveApply` clones once
  on the first pointer move and re-runs the same move on that copy afterwards, because
  `dragSelection(project, baseline, …)` reads the baseline the drag started from and writes
  absolute values, so repeating it lands on the same place instead of compounding. Cloning the
  project per pointer move measured **28 ms and 78 MB** on an imported campaign — a second of
  dragging allocated about five gigabytes, and inside the VS Code window the collector could
  not keep up and the whole editor went down. With one copy per drag the same drag costs
  **1.6 ms per move** and one copy in total. Validation runs once for the state the drag starts
  from and once for the state it ends on, not sixty times in between; a move the engine refuses
  drops the working copy and puts the project back where the drag started.
  Object sets preserve each member's world height when crossing different sector floors.
  Floors and ceilings can be raised and lowered in 3D with a live numeric readout
  (undone through the normal edit path), so imported geometry is movable
  vertically as well as horizontally; per-vertex slopes are not implemented. Ceilings are
  visible from below, off-screen selection helpers are culled, and vertex
  markers only appear for the selected vertex or the endpoints of the selected
  wall.
- **Actors (imported game behaviour):** DECORATE and ZScript actor definitions
  from the imported WAD/PK3 chain are compiled into an editable actor table:
  health, speed, damage, pain chance, radius/height/mass, reaction time, flags,
  sounds, drop items and the full state machine (labels, frames, durations,
  fullbright, action functions). When the game folder contains `gzdoom.pk3`, its
  own definitions are used, so vanilla monsters and weapons run their real state
  machines; a plain WAD import falls back to built-in classic Doom actor data.
  The runtime executes those states at Doom's 35 Hz tic rate: `A_Look`,
  `A_Chase`, `A_FaceTarget`, the missile/melee branch selection, the classic
  attack functions, `A_Jump`/`A_JumpIf*`, `A_Pain`/`A_Scream`/`A_NoBlocking`,
  projectiles and the weapon `Ready`/`Fire`/`Flash` cycle with `A_WeaponReady`,
  `A_ReFire`, `A_FireBullets`/`A_FireShotgun`/`A_FireMissile`/`A_FirePlasma`,
  `A_GunFlash` and `A_Light0-2`. Action functions without an engine equivalent
  are collected by name and reported instead of silently ignored.

  Two details decide whether an imported weapon feels like the original. First,
  GZDoom's native weapon action functions start their own `CHAN_WEAPON` sound;
  a DECORATE/ZScript state only names `A_FirePistol`, so the runtime plays the
  matching SNDINFO name (`weapons/pistol`, `weapons/shotgf`, `weapons/sshotf`,
  `weapons/chngun`, `weapons/rocklf`, `weapons/plasmaf`, `weapons/bfgf`,
  `weapons/sawfull`, `*fist`) or the shot would be silent. Second, an actor's
  `Speed` is map units per 35 Hz tic while the runtime moves things per second,
  so a missile multiplies by 35 (an imp ball's `Speed 10` is 350 units/s, a
  rocket's `Speed 20` is 700). Missile artwork comes from the actor too: the
  `Spawn` frames become the in-flight sprite clip and the `Death` frames the
  impact clip, so a mod's fireball looks like the mod drew it instead of
  falling back to a plain sphere.

  Action functions the runtime cannot execute are skipped at the frame that calls
  them, so they are reported instead of silently doing nothing. The import report
  names them (once per game rather than once per level), the Actors tab shows a
  note listing each missing function with the actors that use it, playtest logs
  record every one that actually ran together with those actors, and the read-only
  `actor_unsupported` MCP tool returns the full set. The scan covers the
  actors the level really runs — things placed in the map, the weapon slots and the
  actors their actions name — rather than every actor gzdoom.pk3 describes, which
  would otherwise report Heretic and Hexen weapons a Doom level never uses. Weapon
  states are checked against the weapon state machine rather than the shared action
  table, because the two paths differ: a weapon calling `A_JumpIf` reports a gap
  while a monster calling it does not. The actor
  table is edited in the Actors tab (stats, flags, sounds, state frames in
  DECORATE syntax) and by the `actor_list`, `actor_get`, `actor_unsupported`,
  `actor_update` and `actor_reset` MCP tools. `DoomEdNums` blocks bind editor numbers, and LANGUAGE
  keyword strings (`$TXT_MAP01`, `$GOTSHOTGUN`) resolve through the project
  string table. Adjacent quoted LANGUAGE strings concatenate, escape sequences are decoded
  once, and English entries take precedence over defaults regardless of section order.
  DEHACKED patches are applied too: `Thing N` (mobjinfo indexes and
  editor numbers), `Misc`, `Ammo`, `Weapon`, `[CODEPTR]`/`Pointer`, `Text`
  replacement blocks (old and new strings counted in characters, line breaks included)
  and the classic fullbright frame usage. ACS map scripts run natively (below) and ZScript code beyond
  defaults/state blocks are still not executed.
- **Playtest logs:** playing a map writes its failures to `logs/playtest/`, one
  newline-delimited JSON file per play session, because an error in a playtest is
  gone the moment the tab closes. The browser logger (`public/playtest-log.js`)
  captures uncaught errors and rejected promises, editor operations that throw, ACS
  scripts that stop, line specials the runtime does not perform, action functions
  with no engine equivalent, and audio/renderer failures; the service
  (`server/playtest-logs.js`) appends them with an `index.json` cache for the panel.
  Records carry the level, project, renderer, difficulty and play-time so a single
  line is readable on its own, and a repeating failure is stored once with a repeat
  count instead of once per frame. The session header also records `viewSize`, the
  HUD and status-bar element counts, the level's music track and its sky: a missing
  HUD or a silent level is then answerable from the log instead of from memory (the
  header used to drop those fields even though the app computed them). Actors found
  below their sector floor are logged once with the actor name and how far under it
  was. Frame stalls are logged too: `shared/perf.js`
  keeps session-wide stall and worst-frame totals beside its rolling window, and the
  app writes a `performance` warning naming the stalled frame with the entities,
  projectiles and effects that were live at the time; the stop record summarises
  frames, stalls and the worst frame. A stutter therefore leaves evidence in the
  same file as every other playtest failure. Bounds are enforced on both sides — 400 records
  per request, 240 records per minute, 20,000 records and 4 MiB (UTF-8 bytes on disk, header
  included) per session file,
  the 60 most recent sessions — and a session that reaches its limit records that
  fact instead of silently dropping the rest. When the service is unreachable (or
  the game runs as an exported build with no service) records are kept in browser
  storage and retried on the next page load. The Logs tab lists sessions with their
  error and warning counts and shows each record with its details; the
  `playtest_log_list` and `playtest_log_read` MCP tools expose the same data to the
  assistant, so a failure can be diagnosed from the log instead of guessed at.
- **Map scripts (ACS):** a level's compiled `BEHAVIOR` module is parsed and
  executed by a real ACS interpreter, not translated by hand: the script
  directory (`SPTR`/`SNAM`/`SFLG`/`SVCT`), string table (`STRL`/`STRE`, including
  the encrypted form), functions (`FUNC`/`JUMP`) and initial map variables
  (`MINI`) are read, and the p-code table GZDoom uses is implemented for
  stack/arithmetic/logic/variables (script, map, world and global, scalar and
  array), control flow (`goto`/`if`/`case`/`call`/`restart`), `delay`,
  `tagwait`, `scriptwait`, prints and HUD messages, `LSPEC` line-special calls,
  actor queries and mutation, `GetPlayerInput` (Doom button bits), inventory,
  sounds, music, and `ACS_Execute`,
  `ACS_Suspend`, `ACS_Terminate`, `ACS_ExecuteWithResult` and the always/named
  variants. OPEN and ENTER scripts start when the level does; scripts tick at
  35 Hz with per-tic `Delay` and `TagWait` semantics, resuming suspended scripts
  on a second execute exactly like GZDoom. Interpreted state (variables plus each
  script's program counter) is saved and restored with the game, and DECORATE
  `ACS_Execute*` actions in actor states call into the same interpreter. The
  Scripts tab (and the `script_list`, `script_get` and `script_specials` MCP
  tools) shows the script directory and a disassembly of each script, because
  the map ships bytecode rather than source. Unsupported instructions stop the
  script with a named report instead of hanging.
- **ACS libraries (`LOADACS`):** a game's `acs/*.o` modules are loaded in the
  order its `LOADACS` list names them and run alongside the map's own module.
  Each module keeps its own script numbers, string table, functions and map
  variables, so a library's `print(s:"text")` prints the library's string and not
  the map's: `TAGSTRING` interns a module's string into the shared pool with a
  tag, exactly as GZDoom does. Library scripts are addressable as `12`,
  `"name"` or `"library:12"`, their `OPEN`/`ENTER`/`RESPAWN` scripts start with
  the level (Furdoom's double jump lives in `acs/DoubleJump.o`), and a `LOAD`
  chunk's `#include`d function is resolved by name through `FNAM` into the module
  that really defines it, including cross-module calls. Libraries whose `LOADACS`
  dependency is missing behave like GZDoom's: the dependency is reported at import
  and the affected call stops with a named error. `LOADACS` text is also read from
  WAD `LOADACS` lumps with `A_START`/`A_END` modules.
- **Line specials:** Hexen/ZDoom specials on UDMF and Hexen-format lines execute
  through the same table ACS uses (`Door_*`, `Floor_*`, `Ceiling_*`, platforms,
  stairs, `Generic_Door`/`Generic_Lift`, `Teleport`, `Thing_Spawn`/`Projectile`/
  `Damage`/`Remove`/`Activate`, lights, `Sector_SetDamage`, `Player_Set*`,
  exits, and the `ACS_*` entry points), honouring the line's UDMF activation
  flags. Specials the runtime does not perform are reported by number and name
  at import and in the Scripts tab instead of silently doing nothing. Teleport
  destination things (editor number 14) and UDMF thing IDs (`id` → TID) are
  imported so scripts can address things.

  Thing and light specials follow GZDoom's arguments: `DamageThing`/`HealThing` act on
  the activator (damage 0 kills, `HealThing`'s max 1 is the soulsphere limit of 200),
  `Thing_Remove(0)` removes the activator, `Thing_Destroy` kills rather than deletes
  (tid 0 with a tag kills in the tagged sectors, both 0 is a massacre), `Thing_Spawn*`
  give the new thing its newtid, and `Light_Fade` fades over its tics as a `:light`
  sector motion that any later light special replaces. `Line_SetBlocking(id, set,
  clear)` takes flag masks; `BLOCKMONSTERS` only stops monsters, and a one-sided line
  stays a wall whatever is cleared. In ACS, a tid of 0 means the script's activator for
  `SetActorPosition`, `GetActor*` and `Get/SetActorProperty`; `FixedDiv` by zero
  terminates the script like integer division; `ThingCountSector` counts every sector
  with the tag; and things spawned in the same tic get distinct ids. `GiveInventory` of a
  health item heals up to that item's own limit — stimpacks and medikits stop at 100,
  bonuses and spheres at 200 — and never lowers health that is already above it.
  Every stack instruction reads its arguments in source order (the last one on top),
  as GZDoom's `STACK(n)` does: `Give/Take/CheckActorInventory`, `Thing_Damage2`,
  `SetLine/ThingSpecial`, `SetMusic` (whose third argument is unused), `SectorDamage`,
  `ChangeLevel(map, position, flags, skill)`, `GetPlayerInfo` and the seven-argument
  `MorphActor`, which turns players into its player class and everything else into
  its monster class. Instructions that return nothing in GZDoom (`SetCameraToTexture`)
  leave nothing on the stack, and `Random` with reversed bounds swaps them. Only the
  player holds an inventory: items given to a monster or to a tid with no things are
  dropped, `CheckInventory("Health")` is the target's health, `"Armor"` the armor
  points, and health pickups are never held. `ClearInventory` takes keys, ammo and
  armor (the runtime always keeps a selected weapon). `Thing_Damage2` works like
  `Thing_Damage` and returns how many things it reached. A script started by an
  actor's `ACS_Execute*` state action has that actor as its activator, and
  `ActivatorTID` reports its tid. `GetActorAngle` reads the player's current facing
  (kept on `state.player`, not on its entity), and `SetActorAngle` turns the player or
  every thing with the tid. Numeric class arguments of `ThingCount`, `Thing_Spawn*` and
  `Thing_Projectile` are Hexen spawn numbers (`T_IMP` is 5, `T_IMPFIREBALL` 10; the
  table is `DOOM_SPAWN_NUMBERS` in `shared/doom-assets.js`), not editor numbers; a
  number the table lacks still falls back to an editor number. `SectorDamage` follows
  GZDoom's flags — `DAMAGE_PLAYERS` (1) and `DAMAGE_NONPLAYERS` (2) pick the victims,
  things off the floor are spared unless `DAMAGE_IN_AIR` (4), and `DAMAGE_NO_ARMOR` (16)
  skips armour — and its damage goes through armour and invulnerability like any hit.

  Binary Doom maps are a different language: their lines carry Doom's own
  numbers, where 19 lowers a floor and Hexen's 19 stops a thing. The importer
  names them from Doom's table (`shared/doom-specials.js`), so a report never
  claims a Hexen meaning for a Doom number, and it only calls a special missing
  when the translator that owns that numbering really cannot perform it.
- **Event sheet:** scene-wide and object-attached ordered rules, multiple AND
  or OR conditions, optional NOT on non-triggers, nested sub-events,
  comments, active/collapsible groups, ordered actions, enabled/once flags
  and owner-aware targets. Compact object/condition/action rows open searchable
  command and parameter dialogs instead of showing all controls inline.
  Conditions: scene start, every frame, key-down edge, proximity to an object.
  Actions: message, set/add variables, object-local variables, math/text expressions, teleport the player, destroy an
  object, set an object's position and set its angle. Physics adds contact/
  trigger enter, exit and overlap, player grounded, impulse, force and velocity.
  Models add animation-finished conditions and play/stop clip actions.
- **Editable Engine defaults:** fresh projects have an Engine branch in the
  Project tree with Input, Player, Combat, Weapons, Enemies, Pickups, World and
  HUD sub-event sheets. See the scope and execution details below; these are
  an FPS scripting foundation, **not complete Doom gameplay**.
- **Environment:** editable sky/floor colors, typed global variables and GLSL effects.
- **HUD designer:** independent responsive overlay layouts, drag/resize editing,
  anchors/pivots, parent panels, layers, nine-patch images, sprite frames,
  web/grid-bitmap fonts, scoped CSS, keyframed animation and clickable visual scripts.
  The default original FPS status bar shows real health, armor, ammo and messages,
  with a crosshair, scripted shot/damage feedback and a cursor-mode Resume control.
- **Assets & sectors:** import PNG/JPEG/WebP images, browse decoded WAD textures,
  flats, skies, object sprites and weapon images; select sectors and edit their
  floor/ceiling heights, surface materials, light level and sky flag.
- **Play preview:** click the view to capture the mouse for horizontal/vertical
  mouse-look (pitch limited to +/-85 degrees). Escape releases the cursor;
  Escape again opens the pause menu; Stop exits preview. **Capture mouse** also explicitly requests
  capture and the status inside the preview explains success or denial.
  If an embedded browser refuses pointer lock, **Open Studio window** opens
  the standalone editor, or **Open in system browser**
  opens it in your desktop browser (both ask to save unsaved edits
  first); click Play and Capture mouse there. This does not bypass browser
  security or grant permissions automatically. With capture unavailable,
  right-drag looks in event-driven projects; legacy projects use left-drag.
  WASD movement, arrow-key turning, wall collision, colored
  or textured sector geometry, floors/ceilings, two-sided openings, masked
  midtextures, animated upright billboard sprites, weapon overlay, sector light
  and up to 16 colored point lights without shadows. Movement checks 56-unit
  headroom and at most 24-unit upward steps. Preview state resets each session.
- **Rapier 3D:** fixed-step sector collision, a gravity-driven capsule player
  (Space jumps), and opt-in fixed, dynamic or kinematic object bodies with
  box/ball/capsule colliders, sensors, mass, friction, restitution and rotation
  locking. Scripts synchronize teleports, rotation and object destruction.
- **Blockbench models:** import `.bbmodel` projects (cubes, groups with pivots,
  per-face atlas and box UVs, embedded textures, baked animation clips) or
  uncompressed GLB/glTF 2.0 with meshes, UVs, PNG/JPEG/WebP textures, PBR
  materials, node hierarchy, skins, morph targets and exported animation clips.
  Import by file picker, folder or drag & drop onto the asset browser. Instances
  have independent skeletons/mixers. Legacy `KHR_materials_pbrSpecularGlossiness`
  diffuse/specular colors and glossiness are mapped to Three.js physical materials,
  including converting the glossiness texture alpha channel to roughness.
- **Projects:** validated JSON import/export, automatic and manual local-server saves,
  browser draft backups, revision conflict detection and explicit draft restore.
- **WAD import:** map selection, bounded parsing of little-endian classic Doom
  records, `PLAYPAL` palettes, `PNAMES` and composed `TEXTURE1/2` wall textures,
  64x64 flats and column/post sprite/weapon decoding, including transparency.
  Images used by the map, its selected sky, representative weapon frames and
  classic status-bar artwork are imported, not the entire WAD asset library.
  WAD status bars become editable layouts with raster digits, animated face
  frames and actual inventory bindings, alongside editable pickup/input scripts.
- **DeepSeek:** server-side function-calling loop with shared validated tools,
  bounded requests, explanatory drafts and explicit approval. An AI request saves
  the current project locally first. Applying a draft is undoable and autosaves
  like other project edits.
- **MCP:** authenticated Streamable HTTP tools and an active-project resource,
  tested using the official SDK client.

### HUD overlays

Open **HUD** in the document tabs or **HUD overlays / Game HUD** in Project.
Fresh projects include an original Doom-inspired status bar, not commercial Doom
artwork. New WAD imports reconstruct the WAD's classic status bar automatically.
Existing saved projects remain unchanged: reimport their WAD to obtain its
status bar (save/export edits first), or choose **Install editable game HUD**
for the generic overlay. HUDs share project save/export, draft backup,
undo/redo and approved AI/MCP edits. They composite above the WebGL scene and its
weapon overlay; they are not text below the game canvas.

Deleting HUD content releases references in layout rules, reusable scenes and timeline cues.
Rules gated by the deleted content lose their whole branch, not just their condition.
Animation completion remains observable across the game and interface clock phases.

- Add **text, panel, image, bar or button** elements. Select in the element list
  or canvas; drag to move and use the cyan corner to resize. Properties expose
  exact position, size, rotation, scale, opacity, z-order, visibility, colors and
  text alignment. Edit transformed elements numerically; direct drag/resize
  currently requires unrotated, unit-scale elements and parents.
- **Anchors** are normalized left/top/right/bottom fractions of the screen or
  parent panel. Equal pairs pin an element; different pairs stretch it. Position
  is an offset from the first anchor, and size is added to the anchor span
  (negative stretch sizes provide margins). Pivot fractions position the box
  relative to that anchor and define the rotation/scale origin. Parents must
  precede their children. Layer order is local to each parent.
- The layout has a virtual **design resolution**. **Fit** scales uniformly and
  extends the logical viewport on wider/taller screens, so anchors stay at screen
  edges; **Stretch** scales X/Y independently. **Integer** chooses whole pixel-art
  scale factors when space permits, with fractional downscaling on small screens.
  Preview 16:9, 4:3, portrait or ultrawide in the designer.
- Assign an image from the Asset Browser, or **Import Canva / image** using
  PNG/JPG/WebP exports (at most 2048 x 2048). Transparency is preserved after PNG
  normalization. Canva artwork is imported as a **flattened image**, not a native
  Canva document or recovered editable layers. SVG, PDF, arbitrary HTML and
  proprietary Canva project imports are not supported.
- Enable **Nine-patch** on an image and set four source-pixel borders: corners
  remain fixed while edges and center stretch. Alternatively use **Sprite
  frames**, specify a regular columns/rows grid and animate the frame property
  with step interpolation. Nine-patch and sprite mode are mutually exclusive.
- **Import web font** embeds WOFF/WOFF2/TTF/OTF (up to 4 MiB before base64).
  **Bitmap font** registers an existing image atlas using fixed cell dimensions,
  columns and explicit character order. Raster glyphs retain atlas colors;
  missing characters occupy blank cells. Imported fonts and metadata can be
  edited/deleted under **Fonts**; referenced fonts cannot be removed. Use only
  fonts/artwork you have permission to embed. External font URLs are not loaded.
- **Import .css** merges named visual classes; **Edit CSS** replaces the authored
  class collection. Assign a **CSS class** to an element. Only `.class { ... }`
  rules are supported, with colors, borders, radius, shadows, padding,
  letter-spacing, line-height, font weight/style, text transform/decoration and
  outlines. Page selectors, pseudo-selectors, `@rules`, URLs, variables and layout
  overrides are rejected. Geometry/font size remain explicit HUD properties.
  CSS is stored as scoped declarations, never injected as a page stylesheet.
- **Animation timeline** creates named clips with duration, loop/autoplay,
  target/property tracks, editable time/value keys and linear/ease-in-out/step
  interpolation. Preview/reset without running gameplay. Animate position, size,
  opacity, scale, rotation, bar value, font size or sprite frame. Playback applies
  the first pose immediately, holds the final pose, and fires a completion
  trigger once for a non-looping clip. Stop holds the current pose; replay
  restarts. If clips target the same property, the most recently started active
  clip is applied last. Image tiling, skeletal UI animation and rich-text/font
  shaping for bitmap atlases are not implemented.

**Screens are the HUD's scenes.** A HUD is one canvas with one set of fonts and CSS classes, and a
*named screen* is a group of its elements that switches on and off as a unit — the HUD equivalent of
a scene you spawn. **HUD screen** in the designer's settings picks which one you are laying out; the
canvas, the element list and the properties panel then show only that screen's elements, stacked over
the same design resolution, so an overlay lines up with the game HUD rather than drifting away from
it. **+ Screen / Rename screen / Delete screen** manage them (a screen with elements cannot be
deleted: move or delete its elements first), and **Starts hidden / Starts shown** sets whether it is
up from the first frame. The game's own HUD is the screen `main`, which is implicit rather than
stored — an element that names no screen is on it — so every HUD authored before screens existed
draws exactly as it did. An element's **HUD screen** property moves it between them.

The action that spawns one is `showHudScreen(screen, mode: show|hide|toggle)`: one event brings a
whole dialogue, shop or cutscene up, and one brings it down. `main` may be hidden too, which is how
a full-screen interface takes the game HUD's place and gives it back afterwards. Screens are
validated as part of the HUD (ids unique and not `main`, names unique, at most 32, and every
element's screen must exist), a save stores which ones were up, and the event dialog offers them in
its own picker. The **Visual novel (dialogue screens)** scriptlet is the worked example: two screens,
a zone in front of the player, and three editable rules — entering the zone hides `main` and shows
the first screen and the cursor, **Continue** swaps one screen for the other, **Leave** restores the
game HUD and gameplay input.

**Bindings and visual scripts:** text accepts `{health}`, `{armor}`, `{bullets}`,
`{message}` and `{var:score}` (replace `score` with an existing variable). The
Binding property can bind a whole text/bar directly to one engine value; bars
also expose a maximum. These display real runtime values, reset with each Play.
Additional bindings include `shells`, `rockets`, `cells`, `maxBullets`,
`maxShells`, `maxRockets`, `maxCells`, `ammo` (selected weapon ammo; empty for
melee), `weapon:shotgun`, `slot:3`, `key:blueCard` and `backpack`.
**Visibility binding** shows an element when a numeric/ownership binding is
nonzero; inversion shows its unowned counterpart. **Maximum text characters**
keeps the last N characters for classic three-digit fields.

Choose **Open / attach visual script** on an element, or **HUD scripts** to edit
the ordinary HUD event sheet. Conditions include `hudClicked(elementId)`,
`hudAnimationFinished(animationId)` and
`hudStatChanged(stat,direction:decreased|increased|changed)`. Stat-change rules
observe the net difference since that rule last evaluated, including changes
later in the preceding tick; disabled/skipped rules catch up on their next
evaluation. Actions include `setHUDVisible(elementId,visible)`,
`setHUDText(elementId,text)` (clears direct binding),
`setHUDBinding(elementId,binding)` (empty binding restores authored text/value),
`setHUDProperty(elementId,property,value)`,
`playHUDAnimation(animationId)`, `stopHUDAnimation(animationId)` and
`setHUDCursor(mode:cursor|game|toggle)`. `showPlayerHUD` controls overlay visibility.
All element/clip/font/asset/variable references and property limits are validated.
Bindings take precedence over authored text/bar values until cleared.
Remove referencing rules/tracks before deleting their targets.

**Play input:** press **Tab** (editable default HUD rule) or **HUD cursor / Tab**
to release mouse capture and interact with clickable HUD elements. Resume/Tab
returns to gameplay; capture requires another user click. Cursor mode suppresses
player keyboard/mouse bindings and movement but **does not pause simulation**.
HUD clicks do not fire weapons. Click and animation-completion triggers last one
simulation update. The editor and Play use the same overlay renderer.

MCP and DeepSeek share `hud_install_default`, `hud_set_layout`,
`hud_element_add`, `hud_element_update`, `hud_animation_set` and `hud_import_css`,
plus the usual validated event-sheet/rule tools. HUD font records, CSS classes,
bindings and animation tracks are portable JSON in `project.hud`; embedded font
files join images/models in `project.assets`. No JavaScript is stored in HUDs.

### Arrays

A project can hold **arrays**: named two-dimensional grids of values, edited cell by cell in the
**Environment** tab and read by rules. They exist because the alternative — packing two indexes into
one integer variable — is the thing creators actually did, and it made a board or a table unreadable
in the editor.

`shared/arrays.js` owns them. An array is `{ type: 'number' | 'string', cells: [[…]] }` stored in
`project.arrays`, so `cells[row][column]` is the shape the designer draws and the engine reads; a
save is a plain copy. `setArray` derives the whole grid from a name, a size and a type, and re-derives
it on a resize while keeping the cells that still fit — there is no second place to keep in step.
Limits: 32 arrays, 256 rows, 256 columns, 16384 cells, one scalar type per grid.

**Reading.** An expression reads a cell with `array("grid", row, column)`, and `arrayrows` /
`arraycolumns` give its size so a loop can ask instead of hard-coding numbers. The name must be a
literal — a rule that names its grid by expression could not be validated — while the row and column
may be any expression. Validation reads the cell, so `array("grid", 0, 99)` on an 4-column grid is
refused while the rule is being written, with the grid's real size in the message. Because these are
ordinary expressions they work everywhere one does: `setVariable`, `showMessage`, HUD text,
`expressionCompare` (which is how a rule branches on a cell).

**Writing.** `setArrayCell(array, row, column, value)` and `addToArrayCell(…)` are ordinary event
actions with an array picker; the value accepts `=…`, so `=array("grid", 0, 0) + 1` is a cell update
computed from another cell. `addToArrayCell` saturates at the scalar limit instead of throwing, the
same rule a variable counter follows, because a rule that throws stops the game. The live grids live
in `state.arrays` and start as a deep copy of the authored ones, so Play never edits the project and
restarting a level restores the grid — the contract `variables` already had. A save stores them and
validates every cell against the authored shape and type.

Deleting an array that a rule still names is refused: `arrayReferences` counts both the picker
(`command.array`) and `array("name", …)` inside expressions across events and scenes, and the
designer reports the count rather than leaving a project that no longer validates.

### World workflow

1. Open the editor and click **Play world** to try the starter scene. Walk to the
   energy cell to run the proximity event, remove the cell and increment `score`.
2. Stop preview, choose **Draw room**, then drag a rectangle of at least 32 units
   on each side. Rooms are independent closed rectangles: this is not a CSG or
   sector-joining editor.
3. Select a wall to adjust collision, sidedef upper/middle/lower materials,
   texture offsets and **texture scale**. Imported walls use their sector heights;
   the legacy Height field only controls walls without sidedefs. Drag endpoints to
   reshape the layout. Rooms are not automatically merged into portals.
4. Place an object and select it to edit its Properties. Double-click it in the
   layout, right-hand world-layer object list or Project objects list, or click **Edit object script**,
   to open its attached visual script. Add conditions and actions using dropdowns
   and fields. The Project tree lists each object's script and event count.
5. **Save** persists to `data/project.json`. **Export project** downloads a
   portable JSON document. Browser drafts are separate; **Restore local draft**
   explicitly restores the most recently edited draft on this origin.

File operations, **Import WAD + assets**, **Local WAD library** and draft
restore/reload are in the top **Menu**. WAD import shows progress and errors
inside its dialog. Network/format failures leave the current project unchanged;
retry remains available. Cancel/Escape aborts the browser request and discards
late results (server-side decoding may finish independently). Requests time out
after 90 seconds. Successful imports show expandable notes below the layout.
The imported project is stored immediately; edits autosave, and Save is also available.

If an old tab cannot import and reports a connection failure, run `npm start`
and use the URL printed by that process (normally <http://127.0.0.1:3000>).
Temporary validation servers, such as port 3029, are not the normal editor
service; an already-open page can remain visible even after its server stops.

Rule ordering matters. “Every frame” is frame-based, not a fixed-rate simulation.
“Once” applies per rule per play session. E, F, Q and Space are available as event
keys. Teleport places the player at the authored position without testing
collision, so choose a point inside a playable area.

### Editing in 3D

Click **3D** above the Layout; **2D** returns to the top-down map. This is an
editing view, not Play: scripts, gravity and animation playback do not run,
and no weapon overlay is shown. The player start is visible as an editable
marker. Physics bodies stay at their authored positions while editing.

- **Hold right mouse** and move the mouse to look. While held, **WASD** flies,
  **Q/E** moves down/up, **Shift** multiplies speed by four, and the **wheel**
  adjusts flight speed. Release right mouse to edit. **Fit world** resets the
  camera to an overview; camera position is preserved across project edits.
- **Select / move:** left-click an object, wall, floor/ceiling surface or
  yellow vertex marker. Properties edits update the scene. Double-click an
  object to open its visual script; Delete removes a selected non-player
  object subject to the same reference checks as 2D.
- **Move:** drag a colored axis (red = map X, blue = map Y, green = vertical Z).
  Objects can move in three axes; vertices and wall endpoint pairs move
  horizontally. Choose **Sector handle: Floor / Ceiling** to raise or lower
  that sector surface with the vertical handle. Handles stay visible through
  geometry. Moving an object horizontally preserves its absolute height across
  sectors by updating floor-relative elevation.
- **Rotate object / Scale visual:** select an object, choose a transform,
  then drag an axis handle. Rotation changes the existing yaw angle; scaling
  is uniform and changes sprite/model visual scale, not physics colliders.
  The player has a fixed size. Geometry uses Move; other properties remain
  available in Properties.
- **Place entity:** choose its type and click a visible surface or the ground
  plane. Positions/elevation snap to the selected grid. **Draw room:** drag
  a rectangle on a horizontal plane; the outline previews the rectangle.
  Like 2D, new rooms use floor 0 / ceiling 128 and remain separate sectors.
- **Draw path:** click to drop waypoints; each click extends the route being
  drawn and the curve through all of it is redrawn, so the shape is visible
  while it is being built. Every waypoint carries its own **curve**: 0 is a
  corner (straight in, straight out), 1 sweeps through, and the segment at each
  end bends only as much as that end allows, so a corner never kinks. Escape or
  **Escape or a right click finishes the route and returns the tool to Select** —
  Draw path is a mode, and a mode the pointer cannot leave is a trap, so both ways
  out end it whether or not a waypoint was placed. Click a violet waypoint cube in
  either view to select it and edit its position or curvature in Properties. See
  [Paths](#paths-a-curve-through-waypoints).
- **Show ceilings** defaults off so interiors remain accessible from above;
  toggle it for the complete enclosed scene. Ceiling height handles work even
  while ceilings are hidden. Escape, blur or cancelled gestures discard an
  uncommitted transform. Each completed drag is one undoable edit.
- **Show areas** draws every object's interaction area as an amber wireframe
  box, sphere or capsule, and **Show physics** draws physics colliders in cyan,
  with the player capsule in yellow as the volume events have to catch. Both are view-only overlays: they are
  drawn in a separate group, stay visible through geometry, are never exported
  and never affect selection or the playtest. Box outlines retain the object's yaw, and
  elevated objects and the player retain their absolute height.

This retains the sector map's editing model: planar walls, horizontal floors
and ceilings, object yaw and uniform visual scaling. It is not a general
mesh modeller, sloped-sector editor or rig/animation authoring tool. A completed
edit reloads the scene's resources; large asset-heavy maps may briefly display
a loading overlay. Draft project validation errors are reported without
committing malformed geometry.

### Paths: a curve through waypoints

Rules name waypoints by index — 0 is the first — but nobody should have to know that: an action's
from/to are pickers listing the chosen route's waypoints by name, plus "Last waypoint" for `-1`.
On a closed route "Last waypoint" means all the way round, closing segment included.
Deleting a waypoint also moves every later index down with it, so an action that pointed at
"Depot" still points at Depot rather than at whatever slid into its slot.

A path is a list of waypoints and the curve fitted through them, and it lives in the layout
rather than on any one object (`project.paths`). Nothing about it is specific to walking: the
same curve is a patrol route, a camera track, a timeline's motion, or the spine a ramp or a
piece of procedural geometry is generated along, so it is authored once and referenced by id.

- **Per-waypoint curvature.** Each point carries `curve`, 0 to 1. It is applied as a Hermite
  tangent scale — the tangent at a point is half the span between its neighbours times its own
  curvature — so `curve = 0` makes the two segments meeting there exactly straight, `curve = 1`
  is uniform Catmull-Rom, and anything between bends proportionally. Two segments are never
  worse than their ends allow, which is why a corner is straight rather than merely sharp.
- **Every axis curves.** Height is interpolated by the same rule, so a route over a staircase is
  a smooth climb and not a chord. Waypoints sit at `(x, y, z)` in map space with `y` on the floor
  plane and `z` up, exactly like the map data around them.
- **Closed paths.** `closed` adds the segment from the last waypoint back to the first, which is
  what a patrol route or a looping orbit needs.
- **Waypoints can be named.** A point's `name` is optional; without one it reads as
  "Waypoint 4". The name is a label on the point itself, so it travels with it when the route
  grows or loses points before it — which is what makes "drive to Depot" survive an edit.
  `pathPointLabel` and `pathPointName` (in [`shared/paths.js`](./shared/paths.js)) are the only
  places that decide how a waypoint is spelled.
- **Travel is by distance, not by segment.** [`pointAlong`](./shared/paths.js) takes `t` from 0
  to 1 over the sampled arc length, so a walker keeps an even speed past waypoints that are spaced
  unevenly. It returns the position and the heading in degrees, ready to drive an object's angle.
- **One sampler, one density.** The editor, the game and any generated geometry all call
  `samplePath`, twelve samples per segment by default. A route that looks curved in the editor is
  the same curve in play, because it is the same function and the same number.
- **Curve modes.** Select the whole path to choose `mode`: `smooth` (the legacy Hermite/
  Catmull-Rom curve), `straight`, `bezier`, or `sine`. Omitted settings preserve old paths.
  `softness` (0..1, default 1) blends smooth and Bezier shapes toward the straight chord.
  In sine mode it controls the endpoint envelope: 1 eases the wave into and out of each segment.
- **Bezier handles.** Select a waypoint in Bezier mode to edit `handleIn` and `handleOut`,
  each an `{x,y,z}` offset from that waypoint. Missing handles use the automatic smooth tangent;
  "Reset to automatic handles" removes overrides. Waypoint `curve` also scales those automatic
  tangents, but does not scale explicit handles.
- **Sine waves.** `sine: {amplitude,height,cycles,phase}` controls lateral amplitude (map units,
  default 64), vertical amplitude (default 0), waves per segment (.25..16, default 1), and phase
  (degrees, default 0). Endpoint correction keeps every waypoint exact even for fractional cycles
  and nonzero phase. Softness 1 gives zero wave displacement and wave derivative at endpoints;
  corners in the authored spine can still change travel direction.
- **Face density between waypoints.** Path `steps` is 1..256 slices per segment, default 12.
  The whole-path inspector sets the default; selecting a waypoint exposes **Face density to
  next waypoint** (`point.steps`), with **Use path default density** to remove that override.
  The last point in a closed path controls the closing span; the last point in an open path has
  no outgoing span. Each generated ramp slice is three profile quads (six triangles), with
  two extra end triangles on an open path. The path inspector reports the actual total slices.
  Sine mode automatically uses
  at least 16 samples per wave (up to 256 per segment) to prevent high-frequency aliasing.
  Preview, followers, timesheet motion and generated ramps all share this effective resolution;
  the runtime sampler cache includes every shape setting, handle and per-span density. Waypoint
  distances accumulate the effective span counts, so timesheet endpoints remain exact at mixed
  densities.

The maths lives in [`shared/paths.js`](./shared/paths.js) with
[`test/paths.test.js`](./test/paths.test.js) covering the parts that are easy to get subtly
wrong: a two-point path stays straight at any curvature, a corner lies exactly on the chords,
less curvature bends less, waypoints are hit exactly, height curves too, closed paths return to
their first point, and travel is even across unevenly spaced points.

Editing draws the sampled curve in both views — a 2D line over the map and a 3D line with
waypoint cubes that keep a constant size on screen — and the waypoints are pickable in either, so
the curve can be shaped from whichever view shows it best. Two gestures move one:

- **Grab a waypoint cube** in 3D and drag it: it slides on the horizontal plane it sits at, the
  curve follows live, and the whole drag is one undo step.
- **Leave the mode** with Escape or a right click when the route is finished; the tool returns to
  Select, so the next click selects instead of extending the route.
- **Select a waypoint** and it grows the same three coloured axis arrows an object has (red = map
  X, blue = map Y, green = height), for the moves the first gesture cannot express — a single
  axis, or a change of height. Dragging an arrow moves that waypoint only, and the value snaps to
  the grid the same way vertices and objects do.

The pointer's current drag is published as `canvas.dataset.action` (`transform:x`, `pathPoint`,
`room`, …), which is how the two gestures above can be followed from outside the canvas. A path with no `paths` key at all is a
project that predates them and keeps working; the key is optional in the validator, required in
shape once present (duplicate ids, out-of-range curvature and non-numeric coordinates are
rejected).

**The player start shows which way it faces**, because that is map data nothing else says: the
start has no artwork to face the camera. In 2D it is a dot with a headed arrow, in 3D a flat arrow
lying on the floor at the start's feet, kept a constant size on screen like a waypoint's cube and
published as `playerAt` / `playerHeading` on the canvas. `playerStartPose` in
[`shared/entity-visuals.js`](./shared/entity-visuals.js) decides where the arrow sits and turns it
the way a model turns (`rotation.y = -angle`), so the editor and the game agree about east.

### Zones: a volume with no artwork

A **zone** is an object type whose whole identity is a volume. It draws nothing in play and a
translucent box in the editor, and two rules ask about it: **Player: inside a zone** and
**Player: entered a zone**. The picker lists zones only, so a rule cannot be pointed at a wall by
mistake — and if a saved rule names something that is not a zone, or names none at all, the
runtime says which event is wrong rather than quietly never firing.

- A zone is **born with a room-sized volume** (`ZONE_AREA`, 128³), because an object that can be
  entered with no volume would be a rule that can never fire. The shape picker has no "None" for a
  zone for the same reason.
- **The tools follow the object**, in the **Tool** box where a mapper looks for them: select a
  zone and the list grows *Move object*, *Rotate object*, *Form (resize sides)* and *Scale volume*;
  select a model or sprite and it grows *Move object*, *Rotate / tilt object* and *Scale object*
  instead, with no Form. Choosing one says what a drag on the gizmo or a grip *is*, and for
  selecting it behaves as Select — so `toolMode()` is what every placement branch reads, while the
  box keeps showing the tool you picked. The 3D toolbar's Transform list is the same choice by
  another name and stays in step with it.
- A zone gets **no tilt**: a tilted trigger volume would change nothing a rule tests, so its
  Rotate gizmo shows only the green ground ring. Offering every mode to every object is how a tool
  ends up silently doing nothing.
- **The gizmo is drawn the way Godot draws one** (`public/gizmo.js`): three arrows with cone heads
  to move, a ring about each axis to turn, and a shaft with a box on the end to scale. X is red, Y
  green and Z blue, the arms are a constant share of the viewport whatever the distance, and the
  handle under the pointer lights up — without that, an arm aimed at the camera is a square you
  cannot tell apart from the one beside it. Each handle also carries an **invisible pick volume**
  much wider than the shape, because a one-pixel shaft is a shaft nobody can hit.
- **Forming** moves **one face**, and it is drawn as **an arrow standing on each face of the
  volume**, pointing out of it. The arrows are the handles — filling the faces was the first
  attempt and it was wrong from both ends: inside a large volume the plates covered the whole
  view, and a plate never said which way it moved.
- **Only the grabbed face moves by default.** The opposite face stays exactly where it is, so the
  side grows by the drag and the volume's middle travels half of it. Hold **Shift** to grow both
  faces instead: the size changes by twice the drag and the middle does not move. The readout says
  `(both sides)` while Shift is held.
- **The grabbed face snaps and everything else is derived from it** (`formDrag` in
  `shared/gizmo-math.js`): the size is a whole number, then the middle is taken from the pinned
  face. Snapping the middle and the size separately, or rounding the size after the middle was
  worked out, leaves the face that is meant to be held still drifting — a few units per step, which
  reads as a jiggle while the other face is dragged. For the same reason the middle is applied
  exactly and never snapped again.
- The middle and the floor are not the same thing, so the two axes travel differently: sideways the
  entity's own position *is* the middle, and upwards the entity's elevation is the *floor* — a
  one-sided drag of the top face therefore leaves elevation alone and the height takes the whole
  drag. Round volumes have no sides to tell apart, so their arrows use the positive one.
- A drag is measured along the positive axis, so the side the grabbed arrow belongs to turns it
  round; without that, pulling the left side outwards shrank the volume instead of growing it —
  a face that only worked in one direction.
- In 2D the selected footprint grows **eight grips** — a corner taking two sides, an edge one —
  with the same rule: one side moves, Shift moves both.
- Both views are one undoable edit and snap to the grid, and a side can never go below 8 units (you
  could not stand in it) or above 16 384. The size a drag grows from is the one it **started** at:
  reading it back from the live project adds each frame's growth to the next, which is how a small
  drag once turned a room-sized zone into a tower.
- One pointer handler starts **every** transform drag — an object, a wall, a sector, a waypoint —
  so the volume lookup those drags share answers neutrally for anything that has no volume
  (`volumeAxis` in `shared/scene-edit.js`). Looking a wall up among the objects threw, and a wall
  arrow stopped being draggable at all; the gizmo's build signature is also forgotten when the
  handles are cleared, or the next wall looks like it already has one and draws nothing.
- **How far a drag goes** is measured on a plane that faces the camera, not by projecting the
  pointer's motion onto the axis's screen line (`shared/gizmo-math.js`). Projection divides by the
  axis's *projected length*, so an axis pointing away from the camera — a few pixels long on screen
  — multiplied a 20-pixel drag into thousands of units. On a facing plane the grabbed point tracks
  the pointer, and an axis you are looking down simply becomes stiff to drag, which is what such an
  axis should be. A ring is followed rather than measured: the pointer's angle around the gizmo is
  the turn, signed by whether the ring's axis points towards or away from the camera.
- **The selection outline is the shape of what is selected**, drawn as segments in its own space:
  an object's volume (turned by `areaYaw`, the same number the box, the outline and Form's arrows
  use), a wall's own face, a room's own boundary. It used to be a unit box scaled over the
  selection's bounds, which is the same shape only for an object — a diagonal wall got a box the
  size of the room, and a room with a bay in it got a box that covered the bay.
- **A sprite's box is its footprint and height, not its card.** A billboard always faces the
  camera in yaw (see `UprightSpriteMaterial` below), but its card is a flat sheet in world space,
  so its own box is flat and is the unit box until the first frame has placed it — a selected
  monster used to get a slanted sheet instead of a box around it.
  `spritePlacement` (in `shared/entity-visuals.js`) says where the card is drawn and how big it is,
  from the entity and the artwork, and both the renderer's per-frame placement and
  `boundsOfEntity` use it, so the box is right the moment an object is selected and stands still
  while the camera turns. `canvas.dataset.outlineBox` publishes the highlighted box's size
  (`41x55x41` for an imported ZombieMan: width, height, and a depth equal to the width).
- **A sprite stands up; it does not lie on the screen.** `THREE.Sprite` squares its quad to the
  whole camera basis, pitch included, so pitching the view down laid every monster and pickup flat
  as if the level were a sheet of cut-outs — the reported "everything looks like it is lying down".
  `UprightSpriteMaterial` (in `public/render.js`, the only sprite material the renderer builds)
  instead places the quad in world space: its horizontal axis is the camera's own right vector
  flattened onto the floor, its vertical axis is the world's up. The picture therefore faces the
  viewer in **yaw only** and stays standing, exactly as Doom and GZDoom draw it, so a monster seen
  from above is a monster seen from above. Flattening the camera's right vector can never be a
  zero-length projection, so the basis holds up even looking straight down, where a
  towards-the-target basis would degenerate. Measured on the class against the stock material with
  the sprite 300 units away and 233 below the eye: identical at level (`66x130` both) and in yaw
  (`86x172` both), and at 57 degrees down `66x95` standing against `56x110` lying, at 74 degrees
  `48x57` against `44x85`. The standing quad is also a trapezoid — wider at the top, because its
  top edge is nearer the pitched camera — which is what makes it read as vertical.
  `center`, `scale`, `rotationNode`, `sizeAttenuation` and the pooled effect sprites all behave as
  before; the weapon overlay is a mesh, not a sprite, and is untouched.
- **Rotation** turns the volume: containment rotates the player offset into the zone's own frame,
  and the box in the 3D view and the plate in the 2D view turn with it, so what you see is what
  fires. Round shapes on the ground are unaffected.
- No sprite or model fields are shown: anything assigned there would never be drawn, and a zone
  must not be reported in the grey-placeholder log as "missing artwork" either — it is not missing
  anything. The 2D map draws its footprint as a translucent plate with a dashed edge, the 3D
  editor draws the volume itself, and the zone is only visible while editing.
- It is a normal object otherwise: movable, groupable, scriptable, and it can follow a path.

The conditions share their maths with the older interaction-area ones — a zone *is* an
interaction area, and the difference is the picker and the wording — so both end in the same
`areaContains` test against the player cylinder.

### A model walks its route

An object can be told to follow one of the layout's paths — pick it in **Properties → Follows a
path**. The object stores only which route and how it travels (`entity.path`), so the same route
drives as many models as you like, and editing the path re-shapes all of them.

- **Speed** is in map units per second, unrelated to frame rate: the runtime advances a distance
  along the curve, so a slow machine walks the same route more coarsely rather than more slowly.
- **At the end**: *Loop round again*, *Go back and forth* or *Stop at the end*. All three are the
  same arithmetic on the travelled distance — a loop wraps, a ping-pong reflects over a doubled
  length, `once` clamps — so a back-and-forth route needs no remembered direction.
- **Height comes from the route.** The curve's own `z` places the model, which is what carries it
  up a staircase; gravity is switched off for a follower, because falling would fight the path.
- **The model turns with it**, facing the curve's tangent, and **Facing offset** turns it on top
  of that — imported models disagree about which way is forward, and a 90° offset is usually what
  a GLB authored facing +z needs. Declaring **Model facing** is the exact version of that guess: the
  route then sets the angle to the tangent less the facing, so the nose — not the file's idea of
  zero — runs along the road.
- **Start at** (0–1 of the route) lets a second model set off from the far side of a loop instead
  of on top of the first.

Travel is measured in *three* dimensions, so climbing costs distance: a route up a staircase is
longer than its footprint, and a follower therefore walks it at its stated ground speed.

A route is a **shape**, not a position: an object travels it from where it was *authored*, so three
decorations set along the same curve all move along it and each keeps its own displacement. That
displacement is read once, from the authored position — reading the live one made a looping timeline
carry a truck past the end of its road for ever (100, 200, 300 … for a route ending at 100) and
doubled the distance of a trip restarted halfway. It also means a `followPath` cue always ends on the
waypoint it names, however many times it has run.
All waypoint legs use the **first waypoint** as that reference, preserving the object's authored
offset from the route. A cue from Waypoint 2 to 3 therefore continues where 1 to 2 ended, rather than
rebasing the second leg onto the object's spawn position. Reverse legs and saved mid-leg moves use
the same reference.

A rigid body outranks the route: Rapier writes the object's position back from its collider every
frame, so an object with one is pinned where the physics says, and Properties says so when both are
set.

`shared/path-motion.js` holds the whole of it — `pathDistance` for the three end behaviours,
`followPath` for where a follower stands and which way it faces, and `advancePathMotion` to step
every follower in the level. The editor also publishes the first follower as
`canvas.dataset.pathFollower` (`x,y,z,angle`) in play, which is how a walk is checked from outside
without watching the screen: on a test route the object moved 255 units in four seconds at the
default 64 units/s and its angle followed the curve.

### Timesheets: a timeline an event starts

Timelines are also listed in the **Project** tree, beside the layouts and scene objects: a row
opens the Timesheet tab on that timeline, a double click renames it in place, and **+ Timesheet**
makes one. The tree does not edit the project itself — it calls the panel (`add`, `rename`,
`select`, `remove`), so the tab and the list always show the same timeline, and the list is redrawn
with every project edit.

**The tree answers a right click on every row.** Rows used to have a menu only where a list had
been wired up, so a layout or a timeline answered with nothing and the tree looked broken where it
was merely unhandled: a layout row now offers *Edit*, *Rename…* and *Copy layout id*, a timeline
row *Open*, *Rename…* and *Delete timeline*, and the object and scene rows keep the menus they had.

**Deleting an object takes its names with it, or asks first.** An object is named by more than the
action target the old guard knew about: a condition's `entityId`, a condition's `otherId`, a
`spawnEntity` `templateId`, a zone condition's `zoneId`, object/property expression targets,
an event's `ownerId`, and a timeline cue's `ownerId` or cue action all
count, in the layout *and* in a scene object's own rule list. Three of those used to slip past
`removeEntity` and leave a project that no longer validated — or, for a scene, one that validated
and quietly stopped working, because a scene's rules are not checked against their own targets.
[`shared/references.js`](./shared/references.js) answers both questions in one place
(`entityReferences`, `stripEntityReferences`, `rewriteEntityReferences`) so the guard, the dialog
and the cleanup cannot drift apart.

Deleting something that is still named opens a dialog that lists every rule and cue by name, each
one a link that opens it — the event on its sheet with its card flashed, the cue selected on its
timeline. The author then picks one of two answers:

- **Delete them too** — the rules that named it go with it: an event or cue owned by the object is
  its script and is removed whole. A condition naming it removes the whole event branch, so
  deleting a filter cannot make its actions unconditional. Action-only references are removed
  individually. Empty leaves are dropped; surviving parent gates and unrelated commands remain.
- **Keep them and put an empty object in its place** — a stand-in takes over the name and
  every reference is re-pointed at it (`standInFor` in [`shared/project.js`](./shared/project.js)),
  including literal targets in expressions without rewriting unrelated text or variable names.
  The stand-in retains type, position, angle, health, local variables, signals, interaction area
  and rigid body; a model stays only when animation rules require it. `removeEntities` performs
  rewriting/cleanup and deletion in the same editor commit, so one Undo restores both the object
  and its scripts. Async deletion errors are reported through the editor's normal error handler.

**A name in the tree renames where it is read**: `beginInlineRename` in
[`public/app.js`](./public/app.js) swaps the row's text for an input (Enter accepts, Escape
cancels, clicking away accepts), and layouts, scene objects and timelines all use it. A layout's
rename goes through `editGame`, because a plain edit shares the campaign with the project it
replaces — writing the name through the shared table changed the undo snapshot as well and made
the rename impossible to undo. The layout row keeps its id visible and renames only the name: the
id is what the campaign, the saves and the rules refer to.

**Undo depth is a memory budget, not a step count.** `historyLimit` used to hand a campaign
three steps and a plain map forty, which meant that editing a layout in the imported game threw
away most of what the user had just done — an editor snapshot of the campaign measures 0.09 MB,
because `cloneProjectForEdit` shares the actors and the game, but it only *copied* the 24 MB game
when the edit touched it. [`shared/undo-depth.js`](./shared/undo-depth.js) weighs what a snapshot
really keeps (`snapshotWeight` counts the records it copied and the asset *array*, not the shared
tables) and converts that into steps against a 48 MiB budget, clamped to 3–40. An edit that has to
deep-copy the game (`deepGame`) is the expensive case and is capped at `UNDO_DEEP_GAME_STEPS`,
while everything else, in a campaign as much as in a map, gets the depth its weight allows.

**The asset table is shared, so an asset edit replaces its entry.** Copying the assets costs about
15 ms per edit on the imported game (they are the megabytes), so `cloneProjectForEdit` hands the
next project the same asset objects and only copies the array. The price is a rule: an edit that
changes an asset has to *replace* that entry rather than write through it, or it changes the undo
snapshot too and undo becomes a no-op — the same trap as `editGame` above, and the reason
`updateAsset` in [`shared/project.js`](./shared/project.js) exists. Renaming an asset and
re-importing a sound over an existing one both go through it.

**Timesheet** is the editor's video-editor timeline. A timesheet is tracks over one clock, and a
cue is a labelled moment on a track that carries a list of ordinary visual-script actions. Nothing
in the timeline is a second scripting language: a cue holds actions from the same catalogue the
event sheet uses, so a cue can set a global or an object's local variable, move an object along a
route, play an imported sound, or start another timeline — and every action keeps its tooltip,
its validation and its editor.

Select cues using **Ctrl/Cmd-click** to toggle individual cues, **Shift-click** for a time-ordered
range, or **Ctrl/Cmd+A** for all cues. A plain click selects only that cue; clicking empty track
space clears the selection. Right-clicking an already-selected cue keeps the group selected.
Drag any selected cue to move the group while preserving its time and track spacing; movement
is clamped as a group at the timeline/track edges. Delete/Backspace or **Delete cues** removes
the selection in one undo step. Cancelling a drag does not change the project.

Use **Copy cue(s) / Paste cue**, **Ctrl+C / Ctrl+V** (Cmd on macOS), or the cue's right-click menu.
The clipboard keeps deep copies of all selected cues' actions and targets. Paste and **Duplicate**
place fresh cue ids horizontally beside the source group's right edge, using actual card widths
and an eight-pixel gap at the current zoom (rounded forward to the 0.05s time grid), rather than
a fixed 0.1s offset. Occupied destination space is skipped without shifting existing cues. Group
copies preserve their relative times and track assignments; repeated pastes follow the previous
copy. The timeline grows if needed (up to its one-hour limit), and each group paste is one undo
step. All pasted cues are selected.
Nearby cue cards stack vertically within their track so each remains readable and clickable;
this is display-only and does not change their times or track assignments.
Clipboard shortcuts in text/number fields retain their normal browser behavior. The cue
clipboard is editor-local; it is not the system text clipboard. Pasting into another
timesheet uses the copied group's visual right edge and matching tracks, or its first track;
invalid object/action references are reported rather than silently removed.

Unhandled editor right-clicks are dismissed instead of falling through to the embedded browser's
native context menu. Text inputs retain their native editing menu; existing editor menus still win.

**Nothing plays by itself.** The runtime only advances a timesheet that a rule started
(`On start of layout` → `Timesheet: start`, written in the Events tab or by the object's
"drive this route on a timesheet" recipe). The panel does not write that rule: a button that
posted an event somewhere else in the project was easy to press twice and hard to find again, so
starting a timeline stays the event sheet's job, where the rule is visible and deletable like any
other. That keeps one rule for the whole engine: the layout is data, and events are what make
things happen — including time.

- **A timeline is deletable without leaving rubble.** `removeTimesheet` in `shared/timesheet.js`
  drops `startTimesheet` / `stopTimesheet` / `setTimesheetPaused` actions that name the timeline
  from every rule and every other timeline's cues before removing it, because a project that names
  a timeline it does not have is invalid. A rule whose actions were *only* that one goes too — it
  existed to start this timeline and has nothing left to say — unless it owns sub-events, which
  makes it a parent rather than a start button. The panel's message says what went with it.
- **Every rule has a visible delete.** The × on a rule's header row deletes that rule and its
  sub-events (right-click → *Delete this rule and its sub-events* is the same), so a rule added by
  accident does not look permanent.

- **Cues are compiled, not interpreted.** `timesheetCueEvents` turns each cue into an ordinary
  rule whose condition is the private `timesheetCue` condition (id, cue id). The rule tree merges
  those generated rules with the project's own events and caches on a signature of the timelines,
  so a cue runs through the same condition/action pipeline as a hand-written rule and can carry a
  target object (`ownerId`), in which case `$self` means that object. Generated IDs stay within
  the event ID limit and avoid authored IDs, including sanitisation and truncation collisions.
- **A cue fires once per pass.** `cuesBetween` reports the cues in a step's half-open interval, so
  a cue at 0 s fires as soon as the clock starts and a cue that lands exactly on the loop boundary
  belongs to the step that ends there. A step that straddles the wrap is split, so nothing is
  skipped when a frame is long. Actions execute in crossing order, not cue-list order; the
  end-of-pass cues run before the next pass's zero-time cues.
- **`stop` and `pause`** are actions too: `stopTimesheet` forgets the run, `setTimesheetPaused`
  holds the clock where it is and resumes from there, including any pending zero-time cue.
- **Timelines are saved.** The run clock is part of the game save: reloading a saved game resumes
  the timeline where it was, paused or playing.
- **A runtime field has to be declared before it can be saved.** `captureGameSave` packs every
  state field except the ones in `omitted`, and `restoreGameSave` refuses any field that is
  neither in a fresh runtime nor listed as `optional`, so a field invented lazily during play made
  the save that contained it unloadable ("unknown runtime field pathCompleted"). Derived and
  transient fields belong in `omitted` (a path tween's sampler, a lightning flash, the teleport
  fog, the tic counter); real state that a save should keep belongs in `optional` (a boss's
  `bossDefeated` latch, an ACS caption). `test/save-game.test.js` pins that a save taken while
  those effects were running still loads.
- **ACS saves are explicit snapshots.** `scriptState` is a non-enumerable,
  on-demand accessor, so enumerating runtime fields alone does not capture it.
  Saves explicitly include its snapshot and restore it into the new interpreter:
  active instructions, delayed scripts, function returns, local and shared arrays,
  variables, dynamic strings, RNG and fractional tic progress all resume together.
  Function frames retain the caller's locals and module; script-local arrays are
  private to their script/function. Array writes consume an index followed by a
  value; only map arrays obtain their id through a variable slot. Invalid ACS
  snapshots fail before replacing interpreter state; older snapshots without the
  newer optional fields remain readable.
- **Campaign metadata is shared consistently.** Save identities use the same
  level-data partition as level switching: actors, language strings, sound aliases
  and addons belong to the game, not whichever map is selected. Switching maps
  without edits therefore leaves the save namespace unchanged. Campaign assembly
  retains the imported SNDINFO alias/random table instead of dropping it when
  building the shared project.
- **Event branches stay intact.** Indent/outdent moves a complete branch outside
  existing descendant ranges. Deleting an object's referenced trigger removes
  its dependent sub-events, while a parent with surviving conditions and children
  can remain as a gate even after its last action is removed. Scene placement,
  duplication, nesting and portable `.node` imports assign fresh rule ids and
  remap every child to its copied parent; event-capacity errors never silently
  turn scene copies into unscripted nodes.
- **The all-map check distinguishes HUD and menu artwork.** `npm run test:freedoom`
  counts the two status-bar digit fonts and five pain-band face clips separately
  from the menu's small font and interface cursor animation.

**Which way a moved object faces** depends on what it is, because the two kinds disagree about
where "forward" is. A sprite's forward is the engine's — Doom's 0° is east and the frames are drawn
for it — so a sprite is turned *onto* the route. An imported model's forward is whatever its file
says, and the author poses it in the editor to make that readable; snapping such a model to the
route heading is what made a pre-adjusted truck drive sideways, so a model **keeps the pose it was
given and is turned by however much the route bends** (`tweenAngle` in `shared/timesheet.js`,
`facingAngle` in `shared/path-motion.js`). A model whose own axis is still wrong takes one number —
**Facing offset (degrees)** — on the object's route following and on the `followPath` action; the
"drive this route on a timesheet" recipe carries that offset into the cue it writes.
Ping-pong followers reverse their route heading by 180 degrees on the return leg,
while keeping authored model-facing and yaw offsets; disabling **Face direction**
still preserves the object's angle.

**Model facing** is the better answer to the same problem, and the one to reach for first. The
model's Properties carry **Model facing (degrees)**: how far the file's own forward is turned from
the engine's +X, so a glTF exported facing +Z reads 90. **It never turns the model.** The object's
Angle is the mesh's rotation and nothing else touches it, so typing a facing moves nothing on screen
— the number is a statement about the artwork, and only a route reads it. A route aims the nose at
the path by setting `angle = heading − facing` (the mesh is drawn at `angle`, so its nose lands on
`heading`), which is `tweenAngle` in [`shared/timesheet.js`](./shared/timesheet.js) and `facingAngle`
in [`shared/path-motion.js`](./shared/path-motion.js). Until a facing is declared, a model keeps the
pose the author gave it and only turns by how much the route bends, so every project that never sets
one behaves as it always did.

> This is the second meaning of the number. It used to be subtracted from the drawn yaw
> (`angle − facing`), so a project that declared one stored `angle` as "where the nose follows".
> Anything written under that meaning is moved over once, when it is opened —
> `migrateModelFacing` in [`shared/entity-visuals.js`](./shared/entity-visuals.js), recorded by the
> project's `modelFacingSemantics` (and by a `.node` file's), so the picture an author approved is
> exactly what comes back and the shift never happens twice.

Three things make the number findable rather than guessed:

- **An arrow** at the model's feet, in the 2D map and in the 3D view, pointing along the **nose**
  (`noseAngle`: the angle plus the facing, which is where the artwork points). It is drawn **only
  while the object is selected** (`#ff9d5c`; the player start's arrow is `#70ddba` and is always on,
  because a level has exactly one start), at a constant size on screen, and the 3D view publishes it
  on the canvas dataset (`modelFacing`, `facingAt`, `facingDrawn`) so a build can be checked without
  eyeballing it. An arrow on every faced object buried the map in arrows nobody had asked to see.
  The 3D arrowhead meets the shaft at its forward tip; the node editor's 2D heading tick uses the
  same nose angle and map-Y direction, so switching views does not reverse the indicated heading.
  Model markers reset all three rotation axes after cloning the player marker: a west-facing
  player's quaternion otherwise becomes X/Z half-turns that reverse a subsequently assigned yaw.
- **"Measure from the model (90°)"**, in Properties, which reads the axis out of the model's own
  geometry. Almost everything with a front is longer along it than across it, so
  `modelForwardAngle` in [`shared/model-forward.js`](./shared/model-forward.js) measures the
  accessor bounds through the node hierarchy and reports 0 (long on X), 90 (long on Z) or nothing
  when the footprint is too square to say. A truck whose body runs along Z is 90°, and a number
  read off the screen — the truck was set to 80° — leaves exactly the 10° that read as "still not
  aligned" in play. Each node is composed the way glTF means it, **M = T·R·S**: rotating the
  translation by the node's own rotation (R·[S|t]) puts a placed, turned part in the wrong place,
  and a model made of several such parts measures its longest side on the wrong axis.
  A bounding box cannot tell the nose end from the tail end, so the ending is taken from the
  author's own answer — the **declared facing** if there is one, and otherwise the forward their
  **pose implies** (`heading − angle`: a model posed so it looks right next to its route has said
  which end leads). Only when neither exists does the near end of the axis win; a model that then
  drives backwards needs 180 added.
- **"Line this model up with its route"**, in Properties, which needs the object to have a route —
  its own `path` setting, an event action, or a **timesheet cue**. `routesForEntity` in
  [`shared/paths.js`](./shared/paths.js) finds all three, because a truck driven by a timeline used
  to be offered nothing at all and looked as if it followed no route. It writes the facing *and* the
  pose that goes with it: `angle = heading − facing`, so the body is drawn along the road. With a
  measurement the facing is that measurement (the body really does turn by the 10° the eye could not
  see); without one it falls back to the older rule — the model was turned until it looked right, so
  the gap between the route's heading and its angle *is* the file's forward — which leaves the model
  drawn exactly where it was (measured: zero pixels change). The "drive this route on a timesheet"
  recipe does the same for a model with no facing yet, and drops the hand-set facing offset it would
  otherwise double up with.

**A cue can ignore the facing.** The `followPath` action and the object's own route following both
carry **Use the model facing** (`useModelFacing`, default yes). With it on, a faced model's nose is
aimed along the route exactly; with it off, the model keeps the pose it was given for this trip and
is only turned by however much the route bends — the rule everything followed before a facing
existed, which is what an author wants when one model is posed per route. The field is optional in
the schema so every cue written before it existed still validates and keeps behaving as it did.

A faced model is trusted over the recipe's own arithmetic: if a facing is already declared, the
recipe leaves it and the angle alone. The *collider* follows the mesh and nothing else:
`colliderRotation` in [`shared/physics.js`](./shared/physics.js) turns by the object's angle alone,
because the drawn body does the same — subtracting the facing on one side of the pair without the
other is exactly how a truck ends up scraping walls with a box nobody can see.

**Moving along a route between two waypoints** is a cue action of its own (`Path: move object
between waypoints over time`). It records the object's own starting position and offsets it by the
route's arc length between the two waypoints, so a route is a shape that several objects can
travel in parallel, and a model that is already standing somewhere does not jump to the route's
first point. `waypointDistances` in `shared/paths.js` gives each waypoint's distance along the
curve, `startPathTween` records the move and `advancePathTweens` steps it, with linear, ease-in,
ease-out and ease-in-out curves.

**Driving a route from a timeline** has a one-click recipe on the object that will drive it:
Properties → **Drive this route on a timesheet (start to end)**. It builds the three parts that
have to agree — a timeline named `<object> drives <route>`, a cue at 0 s carrying `followPath`
from the first waypoint to the last (`toPoint: -1`, so it follows the route's own end and a closed
route laps), and the `On start of layout` rule that starts the timeline — and opens the Timesheet
tab on the new timeline. The trip takes `route length ÷ the object's path speed`, so a slow truck
and a fast truck take the time they should. The same click also clears the object's own
`entity.path`: a follower and a tween both place the object every frame, and the timeline is what
should decide where it is. `driveRouteTimesheet` in `shared/timesheet-recipe.js` builds the data
and is tested against `validateProject`, so the button itself is only the wiring.

**Sounds** come from the asset library, not from a hard-coded list. `Audio: play imported sound`
points at an asset id and the runtime maps it to the player's sound name, so WAV, OGG, Opus, FLAC
and MP3 all work: `shared/sound.js` lists the signatures it accepts, and the audio player decodes
whatever the browser supports — `decodeAudioData` handles all five, which is why an MP3 drops into
the same slot as a WAV without a conversion step.

The panel itself (`public/timesheet-panel.js`) is only a view: drag a cue in time and across
tracks, double-click the ruler to add one there, right-click for duplicate/move/delete, and edit
the selected cue's actions in the inspector below the timeline with the event sheet's own dialog.
Everything goes through the app's `edit`, so a timeline edit is one undo step.

### Drawing, picking and deleting a route

A path is drawn by clicking: **Draw path** in the toolbar, or right-click → **Create object → Path
(waypoints)**. While the mode is armed every left click appends a waypoint, at the height the
click landed on in 3D, so a route up a staircase is drawn by clicking the steps.

- **Looking around does not end the mode.** Right-drag flies or pans the camera and only a right
  *click* — one that never moved — finishes the route and opens the menu. A mapper places a
  waypoint, turns the view to see where the next one goes and clicks again; ending the mode on the
  drag made the next click select the floor instead of extending the route.
- **The panel carries the way out.** While the mode is armed the route's Properties show
  **Finish path — stop adding waypoints** (Escape does the same); after it ends they show
  **Continue adding waypoints**, which arms the mode again *on that route*, so a finished route can
  be extended rather than replaced.
- **The route itself is clickable in 3D**, not only its waypoint cubes: the line carries the
  path's selection and its pick radius follows the viewing distance, so a route far away is still
  a few pixels wide to the pointer.
- **A picked route has its own move arrows**, standing where the line was clicked — the pick turns
  into a fraction along the route (`selection.at`), so the arrows stay under the pointer and follow
  the route when it moves. Dragging one slides every waypoint by the same shift, so the shape is
  kept; the waypoints' own arrows are still the way to bend it. A route also gets an outline box
  around its waypoints, so a picked route is visible even where the line is thin.
- **Only the selection is lit up.** The route's line is repainted on every selection change, not
  only when a route is selected: a selected line used to stay white after an object was clicked,
  because nothing rebuilt it.
- **Routes are a set of their own.** Ctrl+clicking a route's line in 3D — or one of its waypoints in
  the map — adds the whole route to a set of routes: the arrows then move every route by the same
  shift (absolute from the drag baseline, like objects), each member gets an outline and a marker,
  and Delete removes the whole set in one edit, releasing the objects and actions that named them.
  A set is one kind, objects *or* routes, because moving a route and moving an object are not the
  same operation.
- **Delete and drag mean the set.** Ctrl+click builds a set; every member is outlined as brightly
  as the primary (a faint box does not say what a group, a copy or a delete will act on — the
  arrows already say which one is in hand), dragging one carries the rest by the same shift, and
  Delete removes the whole set in one undo step.
- **Each member also gets a marker that keeps its size on screen.** A box around a monster is a
  few pixels when the view is zoomed out — which is exactly when the set matters — so every member
  after the primary carries a gold cube scaled like a waypoint's, the same trick the route markers
  use (`1.9·distance/height` keeps it about eight pixels at any zoom).
- **Pressing a member keeps the set.** A press that landed on one of the selected objects used
  to collapse the selection to that object, so "start dragging the set" quietly became "drag one
  object" — and the rest only appeared selected again after the drag ended. A press inside the
  current set now keeps it (Ctrl still toggles a member in or out) and the object under the
  pointer takes the arrows, in the map and in the 3D view alike.
- **The set moves absolutely, from the drag's baseline.** A live drag re-runs `dragSelection` on
  every pointer move, and the draft it runs on already holds the previous frame's move — so the
  rest of the set is placed at `baseline + shift`, never at `current + shift`. Adding to the
  current place compounded the shift frame after frame, which is how the neighbours of the object
  in hand shot off across the level while it moved a sensible distance.
- **Delete means the selection.** The Delete key and the 3D view's Delete both work on an object,
  a whole route or a single waypoint.

Deleting has to clear what names the route, because a project that references a path it does not
have is invalid — the delete would otherwise be rolled back with an error and appear to do nothing.
`removePath` in `shared/paths.js` does it in one step: followers simply stop following, and every
`followPath` action in the events, reusable scenes and timeline cues is dropped; the counts come back so the
status line can say what went with it. `removePathPoint` keeps a route at two waypoints or more and
brings any action, including reusable-scene actions, that named a now-missing waypoint index back
inside the shorter route (`-1`, "the last waypoint", stays right by itself). Timeline deletion also
cleans reusable-scene commands while retaining parent gates with surviving children.

### Editable Engine event sheets

**New project** and a fresh server store include editable Engine sheets.
Existing saved projects, including previously imported WADs, are **not silently migrated**:
click **Engine → Install editable FPS starter** to opt in, with undo support.
It preserves authored rules and rejects reinstalling over edited Engine
defaults. Newly imported WADs now include Engine scripts, their reconstructed
status bar, inventory/pickup rules and weapon-selection bindings automatically.
This is still not a complete Doom gameplay conversion. No existing saved project
is changed on startup.

The Engine section contains ordinary persisted JSON rules using the same
condition/action editor as object scripts. There is no hidden `runDoomGame`
command. You can rename sheets/rules, change parameters, add/remove/reorder
rules, disable a whole sheet, and create Game or Engine sheets with **+ Sheet**.
Each rule can be assigned to a sheet and an object, or run **For each**
enemy/pickup/decoration with `$self` referring to that instance.

**A sheet is level data unless it is marked `scope: 'game'`** (**Runs on every
level of the game** in the sheet header, `sheet.scope` in the file). An ordinary sheet is a copy in
each level's data, so a rule written on one map only runs there — an engine *feature* installed as
rules therefore stopped existing at the first level exit, which is what happened to the flashlight.
A game-wide sheet is stored once in the project's own `eventSheets`/`events`/`eventGroups`
(`levelData` leaves it out, `selectGameLevel` carries it across the switch), and its rules may not
name a map object: they run on maps this level has never seen, so `validateProject` accepts only
engine handles (`$player`, `$self`, `$world`, `$all`). `installScriptletRules` takes
`scope: 'game'` for a scriptlet that installs a feature rather than a map effect.

The preview's game view is `#preview-stage`, which is `position: relative` because
the HUD overlay and the game message are absolutely positioned inside it. Without
that, `position: absolute; inset: 0` resolved against the whole play dialog: the HUD
was laid out over the dialog instead of over the canvas, so its status bar was drawn
far below the game view (which reads as "the HUD disappeared") and menu clicks landed
on the wrong elements. `test/preview-layout.test.js` guards the markup and both CSS
files so the stage cannot lose its positioning again.

### Enemy and controller commands

The four generated rules per imported archetype describe what *Doom's* monsters do. A custom
monster usually does something else, so the catalogue carries a second set that acts on the object
the rule picked as `$self`:

- **What it is hunting:** `enemyTargetsPlayer`, `enemyTargetsMonster`, `enemyTargetDistance`,
  `enemySeesTarget`. Doom's `target` is the player until damage switches it to the monster that
  hurt it, so these ask `actorTarget()` — the same answer the AI uses — rather than assuming the
  player. `setEnemyTarget` sets it (`$player`, an object, or `$none`); a name that has stopped
  existing is a rule error, not a silent fallback to the player.
- **How it is doing:** `enemyHealthPercent` (health against `maxHealth`), `enemyFlag` (any
  DECORATE flag by name, through `actorFlag()` so `A_ChangeFlag` overrides count), `enemyFlying`
  (`enemyFloats`, which reads `FLOAT` including per-entity overrides).
- **Why it is not moving:** `enemyBlocked` is "every direction was refused this tic", recorded by
  `moveEnemy` in `state.enemyBlocked`; `enemyPathBlocked` re-runs `moveEnemy`'s own probe along the
  line to its target. The first is boxed in, the second is a wall in the way — different problems
  with different answers (teleport vs. open the door).
- **Making it act:** `wakeEnemy`/`sleepEnemy` (the alert timer the generated rules already read),
  `startEnemyAttack` (`auto` picks `Missile`, or `Melee` when that is all the actor has, and never
  interrupts `Pain`/`Death`), `stopEnemy`, `moveEnemyToward`/`moveEnemyAway`, `faceEnemyTarget`,
  `enemyPain`. The move commands drop `state.enemyMoves` first, so Doom's "keep walking the way I
  chose until the step runs out" does not swallow the command for a few tics.

**Controllers are a pad as well as a keyboard.** `readGamepads` answers in key codes, which is what
makes every existing rule work with a pad; `controllerSnapshot(result)` (both in
`shared/gamepad.js`) is the other half — buttons by name, raw axes and the press edges — stored on
`state.pad` by whichever page owns the pads (the studio preview and the exported game) and omitted
from saves. `padConnected`, `padButtonHeld`, `padButtonPressed`, `padAxis` and `padStick` read it;
`stopControllerRumble` queues `{ stop: true }` on `state.rumbles`, the queue `rumbleController`
already uses, and the host answers it with `stopRumble`.

**Engine scriptlets** are generators that install ready-made rules. They live in
their own **Engine scriptlets** tab next to Engine tweaks, not in the event-sheet
tree, so the tree lists sheets and the tab lists things that create them. Each
scriptlet is its own JavaScript module in the top-level `scriptlets/` folder, including
its installer, remover and metadata. Opening the window or clicking **Reload folder**
fetches the authenticated `/api/scriptlets` manifest and imports its files in the browser.
There is no central registration list and no server restart needed for new files.
See [the module format and complete example](scriptlets/README.md).
For the end-to-end creator workflow, see [adding and writing scriptlets](Docs/scriptlets.md).
`shared/scriptlets.js` supplies definition validation, isolated registries and safe
sheet-removal helpers; `server/scriptlets.js` only lists and hashes files, never executes
them. The known built-in wall-walking generator is also used directly by the existing
`engine_add_wall_walk_demo` MCP tool; custom modules only execute in the browser.
Content-versioned URLs reload edited entry modules. Broken imports, invalid
definitions and duplicate IDs are reported by file in the window; valid files remain usable.
Scriptlets are trusted local editor code, not sandboxed project data. Three scriptlets
ship: **Wall walking** installs the "Wall walking
(experiment)" sheet, **Half-Life movement and surf** installs the "Half-Life
movement (Source)" sheet (see [Half-Life movement and surf](#half-life-movement-and-surf)),
and **Spray (Counter-Strike style)** installs the
"Spray (CS-style)" sheet with one rule: a `keyPressed` condition (`KeyT` by
default) runs `sprayImage`, which paints a chosen image onto the wall under the
crosshair, flat against the surface, for the action's duration. All report how
many rules they added, can be reinstalled (replacing only their own sheet) and
removed, with undo covering either. A scriptlet only ever produces ordinary
editable events, so anything it installs can be inspected, changed or deleted like
hand-written rules — the spray's artwork and key are edited in the event itself.
Built-ins use `installScriptletRules`, which tags sheets with `scriptletId`,
retains renamed sheet settings and allocates generated IDs against map objects,
assets, clips, shaders, sheets, groups, HUD data and surviving rules. Legacy
untagged sheets are adopted by their original name; ambiguous matches fail before
mutation. Optional `present(project)` distinguishes content presence from a zero
rule count, keeping empty sheets and leftover Source ramps removable. Source
reinstallation with additional ramps retains all prior ramp IDs for later cleanup
and rejects invalid/over-capacity counts before changing data.
Scriptlet install/remove callbacks use fully cloned drafts (`cloneAll`), not the
normal geometry editor's shared campaign/assets/actors optimization: custom code
can edit any of those, and neither a failed callback nor a successful edit may
corrupt live data or previous undo snapshots. Built-in rules and runtime behavior
remain ordinary editable events.
Spray installation, image-action validation and the image picker share
`isImageAsset`: video, audio, font and model resources cannot masquerade as spray
artwork, even if a movie is the first imported asset.
Removing a scriptlet uses the same `removeEventSheet` helper as **Delete sheet and rules**:
its sheet, groups and matching rules in layouts and reusable scenes are removed together.
If another rule or timeline cue still names one of those groups, removal is refused before
changing anything. Source-movement ramp removal uses normal object deletion, clearing their
owned scripts, external references and joints instead of leaving an invalid project.
`shared/spray.js` traces the 3D look direction against solid walls, keeps the hit
inside the sector's floor/ceiling and returns the wall's own span, so the decal can
be **clipped to the face it was painted on**: the rectangle is cut at the wall's ends
and at the floor/ceiling (`clipDecalToFace`) and the texture coordinates are cropped
to match, so a spray near a doorway shows a partial logo instead of hanging in the
air. The clipped corners and UVs are stored on the decal, so what is saved is the
finished quad, and the renderer builds one small geometry per spray. An event whose image
is missing (or not chosen yet) reports that through the game message and does
nothing — a misconfigured spray must never take the preview down, which it did when
the action threw. The image picker is `kind: 'image'`, listed by
`imageFieldOptions`; the dialog has to forward the library into the field list (it
did not, which showed an empty dropdown), so the field options have their own test. Decals live in the
impact list (they survive saves), fade on their own timer and cap at 64 so a long
session cannot grow without bound; the artwork is any PNG, WebP or JPEG imported
into the asset library, chosen from a dropdown of image assets in the action
(`kind: 'image'` fields list the library and validate that the id is imported).

**Reordering works like Construct.** Drag a rule by its `⋮⋮` grip or its header:
the line above or below a rule shows where it will land, and dragging onto the
middle of another rule makes it a sub-event (its own children travel with it).
Dragging a condition or an action inside a rule reorders it; the first condition
stays the primary one, so dropping something into the top slot promotes it. All
of this is the same data the Up/Down buttons and sub-event buttons change, so
undo covers it, and `shared/events.js` refuses a drop that would break the
sub-event rules (different sheet, group or object context, or a rule dropped into
its own branch).

**Comments are editable in place**: clicking a rule's comment turns it into a
text box (Enter keeps it, Escape drops it, Shift+Enter adds a line). A rule with
no comment shows its name, and editing that text stores a real comment.

The command catalogue also carries the general-purpose Construct-style
conditions and actions: every N seconds, random chance, live object count,
object facing angle, plus rotate-by, model tilt and set view pitch. They are
declared in `shared/engine-script.js` only, so they appear for every project,
imported or hand-built (`test/engine-generic-events.test.js` proves they work on a
project with no WAD provenance, no campaign and no assets).

Sheets are organizational views of one ordered rule list, not implicit
include graphs. Enabled **beforePhysics** rules execute in list order,
movement/physics runs, then **afterPhysics** rules execute in list order.
Unfiled legacy events execute after physics. `onStart` is true in both phases
on the first simulation update. Once flags and named simulation-time timers
are scoped per owner/for-each instance; unowned rules share scene timers.
Disabled sheets do not execute. Conditions evaluate when each row is reached;
later rows see earlier changes. A deleted owner cannot run later rules.

#### Construct-style sheet workflow

The event editor is an original implementation informed by the official
[Event Sheet View](https://www.construct.net/en/make-games/manuals/construct-3/interface/event-sheet-view),
[Add condition/action dialog](https://www.construct.net/en/make-games/manuals/construct-3/interface/dialogs/add-condition-action),
[Groups](https://www.construct.net/en/make-games/manuals/construct-3/project-primitives/events/groups)
and [Sub-events](https://www.construct.net/en/make-games/manuals/construct-3/project-primitives/events/sub-events)
manual pages. No Construct code, icons or proprietary project format is used.

- Read conditions on the left and ordered actions on the right. Each compact
  row identifies its system category or referenced object. Click to select;
  **double-click or Enter** opens a parameter dialog. Changes apply together
  with **Done**; Cancel/Escape leaves the command unchanged.
- **Add event / Add condition / Add action** uses a three-step dialog:
  category, searchable command list, parameters. Only implemented OpenDLE
  commands are offered, not nonfunctional copies of Construct commands.
- Open the **numbered margin** for event options: name, sheet, group,
  object/for-each context, comment, AND/OR mode, enabled/once, branch movement,
  deletion and **Add sub-event**. Comments display above the event.
  Action dialogs also allow deletion and up/down ordering.
- **+ Group** creates an active group in the current sheet. Edit its name and
  description, assign events through their margin, collapse with its title,
  or toggle Active. Collapse is editor-only. `groupActive` and `setGroupActive`
  expose runtime activity to visual rules; each Play resets authored defaults.
  Deleting a group keeps its events; references must first be removed.
- **Sub-events** are indented and run immediately after matching parent
  actions, before the next sibling. They do not run if the parent is false,
  disabled, already consumed by Once, or its owner was removed. Nested
  for-each events inherit the matching parent instance. A branch shares its
  sheet, group and object context; incompatible changes are rejected.
  Empty action lists are allowed for filtering parents. Nesting is limited
  to 16 levels. Moving/deleting a branch includes all descendants.
- **AND** remains the legacy default. **OR** accepts any matching condition;
  non-trigger conditions can be inverted in their parameter dialog and display
  NOT. Edge triggers such as On start, On key pressed and contact-enter cannot
  be inverted. Existing ungrouped, unnested projects preserve their behavior.

This is not full Construct event-system compatibility: no general object
selection-list propagation, Else blocks, include graphs, expression parser,
functions/local variables, multi-selection/copy-paste, or drag-and-drop
reordering yet. The supported nested object context is explicit owner/for-each,
not Construct's full instance-picking algorithm. Groups are displayed in
execution order; disjoint runs of the same group show repeated headers rather
than silently reordering rules.

The `playerControl: "events"` project setting disables native WASD/arrow/Space
and direct mouse-look handling; before-physics event actions supply them.
Disabling Input really disables authored controls rather than falling back
to hardcoded movement. Legacy projects retain their existing controls.
Rendering, ray intersections, Rapier collision/gravity and event execution
remain native engine primitives.

**Implemented starter and commands**

- **Input:** editable held-key/mouse conditions, local forward/strafe speed,
  turn speed, mouse sensitivity and vertical-look toggle. In Play, left
  mouse fires; click to request mouse capture, or **right-drag** to look in
  browsers without capture. WASD/arrows are ordinary editable rows.
  Space requests a grounded jump through an editable `jumpPlayer` row;
  The editor's **Engine tweaks / Enable jumping** gates it and defaults to enabled.
- **Player:** initial health 100, armor 0, armor divisor 3 and bullets 50 are
  visible initialization actions. Compare/set/add capped player stats and
  compare project variables. Damage absorbs `floor(damage / armorDivisor)`
  armor points, limited by remaining armor; the rest reduces health.
  Divisor 3 represents green armor, 2 blue armor. Pickup rules can change it.
  `invulnerable`, `berserk`, `radiation` and `invisible` are **clocks in seconds**,
  not flags: `advancePowerups` counts them down every frame, `invulnerable > 0`
  blocks damage and shows the god face, `invisible > 0` makes monster hitscans fire
  wide, and `powerupTint` turns the first three into the view tint. A rule that sets
  one is asking for that many seconds of it. Being hurt is the red of
  `feedback.damageCount` (`damageTint`), which `recordDamage` raises and
  `advanceDamage` drains.
- **Weapons (starter projects only):** nine firing rules check selected/owned weapon, held left mouse,
  positive health, sufficient ammo and a shared refire timer. Fist/chainsaw use
  short-range traces; pistol/chaingun trace bullets; shotguns fire 7/20 pellets.
  Launcher/plasma/BFG spawn visible, swept-collision projectiles. Super shotgun
  requires two shells; BFG requires 40 cells. Rocket/BFG impacts apply
  distance-based, wall-occluded splash, including self-damage. On this scripted
  path the BFG splash is an approximation. Every imported project — including a
  plain WAD — now has an actor table with the classic weapons in it, so these
  rules only appear in the untouched starter template; see *Classic weapons for a
  plain WAD* below. Costs, damage dice, pellets, spread,
  range, projectile speed/radius, sound and timing are separate editable actions.
  Number keys 1-9 select owned weapons; switching cannot bypass refire time.
- **Combat:** editable for-each enemy death/removal and player-death message.
  Imported enemy health is initialized by editable archetype rules in Player,
  unless explicit instance health was authored in Properties. Hitscan uses
  player yaw/pitch, nearest live enemies and map wall/floor/ceiling occlusion;
  each enemy currently uses a 20-radius, 56-high hit cylinder. It ignores
  model meshes and non-enemy rigid-body prop occlusion.
- **Pickup reach:** a pickup is collected when the player overlaps it: 36 units per
  axis (Doom's own touch radius), up to 112 units above the player's floor and 32
  below, and — for anything raised more than a step — without tracing a line
  through the wall around a shelf or ledge. That last part matters: a chainsaw on
  a ledge is enclosed by solid walls, so the previous "nearest 36 units and no wall
  in between" rule could never take it from the floor below. Projects imported
  before this carry the old values in their generated rules; `upgradePickupReach`
  widens only the untouched generated numbers (36/56/8) when a project is loaded,
  leaving hand-edited rules alone, and the reach stays editable in Engine →
  Pickups (`playerReachesEntity`, with `reachOverSteps`).
- **Pickups / World:** fresh starter projects organize the original
  object-owned score pickup and welcome event into these sheets. Legacy
  opt-in leaves authored sheet associations intact.
- **Enemies:** imported archetypes receive editable health, visibility/range,
  target memory maintained by an editable renewal rule, collision-aware eight-way chase,
  hitscan/melee or projectile attacks and independent per-instance cooldowns.
  Idle guards use a 180-degree forward view (except at melee distance); damage
  alerts them, and alerted guards can track visible players in any direction.
  Weapon fire wakes rear-facing guards through connected open sectors. Closed
  doors stop noise, one sound-block linedef is crossed but two stop propagation;
  ambush-flagged monsters require line of sight. The `hear_weapon` and
  `remember_target` rules can be disabled or edited independently.
  Chase uses persistent compass directions and obstacle detours; actor facing
  follows actual movement, while `facePlayer` turns toward the player for attacks.
  Imported speeds and walking-frame durations follow classic actor chase cadence
  (for example, the zombie's 8 units per 4 tics becomes 70 units/second).
  Closed doors and ledges block sight, at eye height, and an attack needs sight
  before its distance/random check is even rolled — a monster no longer fires at a
  wall it cannot see through. Attack decisions are evaluated every 8 tics rather
  than every rendered frame.
  Separate decision, wind-up and fire sub-events expose reaction delay,
  attack-pose movement pauses and recovery timers. Cover reached during wind-up
  prevents a hitscan hit or missile launch. Hitscan attacks trace real scattered
  rays (triangular spread up to 22.5 degrees); shotgun guards fire three pellets.
  Spread/pellets, timing and range are editable; old authored `enemyHitscan`
  commands without spread/pellets preserve zero-spread, one-pellet behavior.
  `timerExists`/`clearTimer` implement per-instance pending wind-ups; timerReady
  alone still treats an absent timer as ready.
  A generic profile supports newly placed enemies.
  This is not exact Doom state graphs: movement turn cadence, exact sound-target timing,
  infighting, continuous chaingunner bursts, flying/charging monsters, pain
  interruption/chance, resurrection, lost-soul spawning and arch-vile specials remain.
- **Audio:** `playSound(sound,volume)` refers to an embedded sound by name.
  WAD DMX PCM effects become portable WAV assets; package WAV/OGG/MP3 and DMX
  files import by basename. Custom SNDINFO aliases/random/channel rules are
  reported but not translated yet. Missing standard effects use clearly labeled
  generated OpenDLE sounds, never bundled commercial audio. Import WAV/OGG/MP3
  through **Import sounds**; matching names replace effects without changing rules.
  Assets have audition controls. Play initializes Web Audio from the user gesture,
  attenuates object sounds by distance, limits overlapping voices and stops them
  on Stop. Decode/playback failures appear in editor status.
- **HUD:** an editable action enables the separate HUD layout. WAD imports use
  reconstructed classic artwork and live inventory/face bindings.
  Imported pickup rules use `playerReachesEntity`: 36-unit horizontal axis
  overlap (player plus item radius), with the item between 8 units below the
  player's feet and 56 units above. This reaches bonuses on low shelves without
  jumping, while rejecting items on other storeys or behind blocking walls.
  Distance and vertical limits remain editable; generic `nearEntity` rules
  retain their existing center-distance behavior.
- **World:** classic binary linedef specials/tags are preserved. Imported
  Engine/World rules explicitly connect use/cross/shoot triggers to concrete
  sector-height actions. **E** uses the nearest wall within64 map units;
  manual colored doors accept the matching card or skull key. Supported classic
  door, lift and floor specials become `moveSector` actions with editable
  floor/ceiling, target height, speed, wait and stay/return/cycle mode.
  Teleports (`39`, `97`), blazing key doors (`99`, `133`-`137`), crush ceilings
  (`6`, `25`, `44`, `49`, `72`, `73`, `77`, `141`), stairs (`7`, `8`, `100`,
  `127`) and the raise-to-neighbour / raise-by-value floors (`14`, `20`, `22`,
  `40`, `68`, `140`) are translated too; a teleport's landing position and
  facing come from the tagged sector's destination marker and are baked into the
  rule because that geometry never moves. Monster-only teleports (`125`, `126`),
  texture scrolling (`48`, `85`), donuts and Boom's generalized numbers still
  report by name, since they need thing-crossing, surface UV animation or a Boom
  interpreter rather than a rule. Optional
  `returnHeight` sets a distinct upper endpoint for perpetual platforms instead
  of returning to their initial height, and the optional `bottomWait` is the pause at
  the end of the first stroke — a crush-and-raise piston sets it to `0` because Doom
  reverses the instant the ceiling touches the floor. Closing
  doors reverse on occupants; raising floors stop rather than crush. Platforms
  carry grounded players and objects. Changed surfaces and adjoining walls update
  in the renderer and Rapier collision, without changing the authored project.
  **A crush-and-raise piston travels all the way to the sector floor** — `6`, `25`,
  `49`, `73`, `77` and the silent `141` all come from `EV_DoCeiling`'s
  crush-and-raise cycle, so the ceiling closes onto the floor, reverses at once,
  rises back to the height it started at, rests Doom's `CEILWAIT` of 150 tics and
  comes down again for as long as the level runs. It was baked to the lowest
  neighbouring ceiling less four instead, which on a 48-unit doorway is a four-unit
  twitch — why a level's pistons looked static — and its wait was written in tics
  where the stepper counts seconds. `upgradeCrusherRules` repairs the rules of a
  campaign imported before this on the preview snapshot, so a playtest sees the
  piston without a re-import. A piston closing on a player or a monster reverses on
  it, which is the "does not fully close" of a crusher you are standing under.
  Other specials are reported by number; stairs, crushers, exits/level changes,
  teleports and generalized Boom/ZDoom actions are not translated yet. UDMF action
  numbers/arguments are preserved but not misinterpreted as classic Doom numbers.
- **Sprite animation:** imported patches become portable `spriteClips`
  (`frames`, seconds per frame, loop). Object Properties assigns stand/walk/
  attack/pain/death states. Engine actions set states and play weapon clips;
  missiles reference flight and impact clips, with spheres only when art is
  unavailable. Dead imported enemies play their death frames and retain a
  corpse, rather than disappearing. Classic monster death clips stop at their
  own normal corpse frame, excluding separate gib and resurrection sequences.
  The Assets animation section edits frame
  order, timing and loops. Classic animated surface ranges and Boom ANIMATED
  records create material clips for referenced liquids/walls. Doom's eight
  camera-relative rotations are imported for each animation frame, including
  mirrored dual-name patches such as A2A8; rotation-zero frames remain
  omnidirectional. Directional image assets retain an editable JSON `rotations`
  array of eight `{assetId, flip}` views through save/export and MCP.
  This is not arbitrary DECORATE/ZScript actor-state translation.
- Shared schema/default metadata drives editor command fields and validation.
  MCP/DeepSeek can install the starter, add/update sheets, add/update rules
  and replace projects, using the same validation and portable JSON.

### Export and open: the folder, zipped

**Export project** downloads `<title>.opendle.zip`: `project.json` and the same `assets/` files the
studio saves. It used to be one `.opendle.json` with every texture and sound base64'd inside it,
which is a document nothing can open, diff or repair; a zip of real files unzips into something a
person can look at, and `Open project` takes that zip back (`POST /api/project/unpack` unpacks it
on the server, so there is one implementation of the format, not two).

The editor uses `POST /api/export/project` and `POST /api/export/build/prepare` with `{ project }`,
capturing the current editor state, including unsaved edits. `prepare` answers a one-time
`/api/export/download/<ticket>` URL (a 256-bit secret, valid ten minutes and for one download,
so it needs no header); the page follows it with a download link so the browser's download
manager writes the archive to disk as it streams. `POST /api/export/build` streams the same
archive directly for API clients. Export does not change the stored
project, its revision, or the editor's unsaved flag; automatic saves (or **Save**) persist edits for reopening.
The corresponding `GET` routes still export the last server-saved snapshot for API clients.
`X-Opendle-Assets` carries the project zip's file count, and `POST /api/project/unpack` takes raw
zip bytes and returns the project with its assets inlined. All other routes need the session token.
`server/project-archive.js` reads the archive: bounded by entry count and expanded
size, normalised paths, and only `project.json` and the files it names are read. The packing side
lives in `server/project-folder.js` and ships inside a portable build; the reading side needs
`yauzl` and stays in the studio.

### Object-local variables and event expressions

Object Properties has **Object-local variables**; Environment has **Global
variables**. Both accept numbers, text and booleans. Each object owns an
independent `variables` record, cloned on Play; runtime changes never modify
the authored initial values. Names and types are stable during Play.
`setObjectVariable`, `addObjectVariable` and `objectVariableCompare` target
an instance or `$self` in object-owned/for-each rules. Sub-events inherit that
owner. Existing `setVariable`/`addVariable`/`variableCompare` operate on globals;
addition requires numeric variables.

Their **Local variable** field offers the variables of the object the rule acts
on, and stays typable so a name can be written before it exists — the list used
to be the project's globals, which produced rules that then failed validation.
A global comparison keeps the global list. The parameter dialog is built by
`commandFields` in [`shared/command-fields.js`](./shared/command-fields.js),
which puts the object and the route first because everything below them is
described in terms of them, and is covered by
[`test/command-fields.test.js`](./test/command-fields.test.js).

In numeric/free-text event parameters, prefix an expression with `=`:

```text
=local("speed") * dt
=clamp(player("health"), 0, 100)
="Hello " & upper(local("title")) & " / " & str(global("score"))
=distance(property("$self","x"), property("$self","y"), property("player","x"), property("player","y"))
```

Replace `"player"` in the last example with the actual player object's ID.
Expressions are stored as `{ "expr": "local(\"speed\") * dt" }`, not executable
JavaScript. Literal strings are unchanged unless explicitly marked as expressions.
Resource IDs, variable names, enum choices and bindings remain literal references.
Conditions can use **Compare math / text expressions** (`expressionCompare`).
Imported enemy distance/random attack decisions are explicit expressions in
Engine/Enemies rather than an opaque default AI command.

- References: `global("name")`, `local("name")` (event owner),
  `object("id","variable")`, `property("id","x")` (also `$self`),
  `count("type")`, `player("health")` and other player stats, `time`, `dt`,
  `pi`, `e`, `true`, `false`. Object properties include x/y/z, angle (degrees),
  health, elevation, name, type and doomType; the full list lives in
  [`shared/instance-properties.js`](./shared/instance-properties.js).
- A reference may name an instance ID or an object **type**. A type means "the
  instances this rule picked", so `property("enemy","health")` and
  `count("enemy")` follow a pick and agree with the picked-instance actions;
  outside a rule they mean every instance of the type. A type with nothing left
  answers zero instead of failing, so counting the last enemy's death is not an
  error.
- Math: `abs`, `min`, `max`, `clamp`, `lerp`, `floor`, `ceil`, `round`,
  `sqrt`, `pow`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`,
  `sign`, `log`, `exp`, `radians`, `degrees`, `distance(x1,y1,x2,y2)`,
  `random(min,max)`. Trigonometry uses radians; random uses seeded simulation
  state, not wall-clock randomness.
- Text: `str`, `number`, `concat`, `upper`, `lower`, `trim`, `len`,
  `left(text,count)`, `right(text,count)`, `mid(text,start,count?)`,
  `replace(text,from,to)`, `contains`, `find`. Indexes start at zero;
  `find` returns -1 when absent. `&` concatenates scalar values as text;
  `+` is numeric addition.
  Slice counts/offsets truncate fractions before slicing; replacement strings
  are literal rather than JavaScript dollar-substitution patterns.
- Operators: `+ - * / % ^`, `== != < <= > >=`, `&& || !`, parentheses
  and `condition ? yes : no`. Boolean operators and conditional branches
  short-circuit. Comparisons require matching types.
  Exponentiation binds more tightly than a leading plus/minus.
- Expressions are bounded to 2048 source characters, 32 nesting levels and
  256 parsed operations; results are finite numbers within +/-1e12, text
  up to 4096 characters or booleans. Event fields impose their own tighter
  numeric/text limits. Missing references are rejected on validation;
  invalid evaluated values (division by zero, wrong type, out-of-range result)
  stop Play with the offending rule/field in the error.

MCP `variables_set` replaces a complete initial variable record (omit entityId
for globals). Existing event tools accept expression objects in the same
parameters as the editor. Save/export retains variables and expression source.

### Picking object instances

A rule is about a **set of instances**, not about a type. Both GDevelop and
Construct work this way, and it is why "the enemies below 5 health" needs no
loop: a **pick** condition narrows the set, and every action in the rule then
applies to what is left.

The runtime carries the set in a `Map<type, Set<id>>` threaded through
`visit()` and `runEvent()` in [`shared/runtime.js`](./shared/runtime.js).
Absent means *no narrowing yet, so every instance of the type*; **present but
empty means nothing was picked**, and nothing must not fall back to everything —
otherwise "hurt the picked enemy" would hurt the whole level the moment the last
enemy died. That distinction is the whole reason the map is separate from the
absence of a key, and it is what
[`test/instances.test.js`](./test/instances.test.js) pins down.

- **Sub-events inherit the pick.** `visit()` passes the parent's map to every
  child with branch-local copies, so siblings cannot leak selections into each
  other. Owned roots initially pick their owner, without re-narrowing descendants
  after a parent explicitly widened or replaced its selection.
- **NOT complements within the incoming selection; OR unions successful branches.**
  Every OR branch starts from the same incoming map. Successful global predicates
  preserve incoming selections for types they did not filter.
- **A for-each rule iterates the pick** and narrows further, per instance
  (`ownPick`), so `$self` and the picked-instance actions agree inside the loop.
- **A spawned instance replaces the pick.** After **Object: spawn a new object from
  a template**, `spawnEntity` replaces the pick for that type with just the new
  instance — GDevelop's behaviour, and the reason a spawn followed by
  "set the picked instance's variable" works without naming an ID.
  Spawned copies inherit object-owned root/child rules and autoplay animations;
  their once keys include the spawned ID and survive save/load even after the
  original template instance is destroyed. Player starts cannot be spawn templates.
- **Expressions follow the pick** through `state.picks`, which `runEvent` sets
  for the duration of a rule and restores afterwards, so a value read outside any
  rule still means every instance. Picked actions resolve expressions separately
  for each target; expression contexts read the current entity array after removals.
  Per-target property/variable reads narrow to the target, but `count` retains
  the incoming rule selection. Counting a destroyed authored ID returns zero.
- **A missing local variable picks nothing.** It is not an error at play time;
  authoring still refuses a pick by a variable that no instance of the type
  carries, so a typo is caught while it is still cheap.

Properties are evaluated lazily: health, for example, must not rebuild map geometry.
Floor/elevation read live sector and solid 3D-floor heights, player values use live player state,
animation frame indexes wrap/clamp to actual clips, and velocity readers return map
units per second (including Rapier body velocities). Visual scale writes the actual
sprite axes/model scale rather than inventing an unused `scale` field.
Property comparisons and variable assignments preserve scalar types; transform
expressions use the same numeric bounds as literal transform fields.
Nearest-pick targets and `count("instanceId")` participate in shared reference
discovery, deletion and remapping. The editor and MCP use the canonical pickable
type list for for-each rules.
Camera command references use the same discovery/remapping fields. Camera glides
temporarily override following, interpolate yaw on the shortest arc and start at
the current floor-relative height. Player-following cameras use live player poses;
numeric camera fields share literal/expression validation bounds.

[`test/instance-bughunt.test.js`](./test/instance-bughunt.test.js) covers 35
reproduced regressions plus selection, expression, reference and save/load
integration cases. Real Rapier integration is exercised in
[`test/physics-model.test.js`](./test/physics-model.test.js).
The subsequent 50-root audit adds 58 regression/integration cases across
[`test/instance-hunt-next.test.js`](./test/instance-hunt-next.test.js),
[`test/instance-authoring-bughunt.test.js`](./test/instance-authoring-bughunt.test.js)
and [`test/instance-reuse-bughunt.test.js`](./test/instance-reuse-bughunt.test.js).
It also completes the earlier camera-default correction on the rendered side;
that follow-up is excluded from the 50 new roots.
Command dialogs resolve for-each `$self` contexts against the matching type and
offer common local variables, signals and model clips. Context edits preserve
independently nested loops or reject incompatible edits atomically. Portable
scenes/node files retain type-based scripts, remap internal targets and event
groups, omit external scene targets, and reject duplicate embedded resource IDs.

The category lives in [`shared/engine-script.js`](./shared/engine-script.js)
(`pickAll`, `pickByProperty`, `pickByVariable`, `pickNearest`, `pickRandom`,
`pickedCount`, and the `setPicked*`/`movePicked`/`scalePicked`/`removePicked`
actions), reads properties through
[`shared/instance-properties.js`](./shared/instance-properties.js), and offers
type and property lists through
[`shared/command-fields.js`](./shared/command-fields.js). A for-each rule may
now nest under a plain rule (the reverse stays refused), because that is how a
creator writes "for each of the picked ones": the structure validator
distinguishes the two directions in `canNest()` in
[`shared/events.js`](./shared/events.js).

### Reloading and server restarts

Automatic saves and Save persist the complete project, including Engine rules, to the local server;
opening the editor in another browser uses that saved project, not another
browser's unsaved draft. At startup, a differing browser draft based on the
current server revision is restored and scheduled for automatic saving. Older/unversioned or
conflicting drafts prompt before replacement. Invalid drafts produce a warning
and remain in storage. Explicit Reload still asks before discarding unsaved work.

The editor refreshes its local session token once after a server restart before
retrying an unauthorized request, so Save does not remain broken in an existing
tab. Revision conflicts remain explicit and are never automatically overwritten.
Geometry-only Doom imports with no event rules require confirmation before Play,
instead of appearing to be a functioning gameplay import.

### Play game, imported menus and user settings

#### Full-game import and levels

The WAD/PK3 import dialogs and HTTP import endpoints now default to **Full game**,
not a single-map extraction. The map choice selects the starting level. Use
**Selected level only** (`scope:"level"` for JSON requests or `scope=level` for
uploads) when intentionally extracting one map. Image-only package extraction
is unchanged. The low-level `importWadMap` and explicit-map `importWad` helpers
remain single-map APIs; `importWad` without a map imports the full WAD.

A portable `project.game` stores entry/active level IDs, level names, normal and
secret exit destinations, and native per-level data. Assets are shared and
deduplicated; colliding generated atlases receive distinct IDs and their
references are remapped. Only typed asset references are rewritten: literal messages and
variable values are never treated as IDs. Directional sprite tables retain their own artwork,
while identical rotation graphs still deduplicate between maps. All maps keep their editable geometry, environment,
variables, visual scripts, HUD/menu layouts, animation clips and provenance.
The root project is authoritative for the currently edited level; switching
levels stores those edits before restoring another level. Inactive snapshots
are validated, not treated as opaque unchecked blobs. Save/export includes all
levels. Full-game exports use compact JSON to stay within the 128 MiB file limit.
Large games may exceed browser localStorage draft capacity: the editor reports
backup failures explicitly; save to the local server or export instead.

**Editing level** selects an editable map. The adjoining controls configure
the new-game entry and normal/secret exit destinations. A secret exit with no secret
destination continues to the normal one, as GZDoom does. **Play level** tests the
edited map; **Play game** opens the campaign entry. The preview toolbar's **Level**
selector starts any imported level with fresh inventory without changing the
editor selection or original game artwork. New game resets to the configured
entry unless the imported game's episode menu selects another start map.
MCP exposes `game_level_select` and `game_level_set_routes`; visual scripts
can use `loadGameLevel(levelId)` or `finishLevel(exit:normal|secret)`.

Original episode selection is translated into native editable HUD elements and
interface event rules, not added as an engine overlay. MAPINFO/ZMAPINFO episode
blocks (including bounded includes, `clearepisodes`, removal, name, patch and
`noskillmenu`) populate the imported MENUDEF EpisodeMenu at its authored
position, font and line spacing. SkillMenu's engine-populated difficulty rows
are also converted; previously an otherwise empty MENUDEF template lost these
rows. Classic Doom uses its available episode start maps and M_EPI artwork;
Doom II does not acquire an invented level menu. A single episode normally
skips selection. MENUDEF commands consisting only of `map LEVEL` become native
`loadGameLevel` actions when that level is available; arbitrary console commands
are not executed. Original episode source text is retained under
`gameMenus.episodeSources`. Custom scripted menu classes and arbitrary
script-generated level lists still require translation.

Classic Doom exit specials 11/51 (use), 52/124 (cross) and 197/198 (shoot), plus
UDMF Exit_Normal/Exit_Secret (243/244) with explicit supported player activation
flags, compile into editable `finishLevel` rules. Transitions follow standard
Doom/Doom II normal/secret destinations or supported MAPINFO `next`/`secretnext`
fields; end-game destinations end the campaign. Health, armor, ammo and weapon
inventory carry across exits; keys and per-map world state reset. Generated
initial-player-stat rules use `levelTransition` so they do not erase carried
progress. Manual level selection starts fresh. Arbitrary scripted transitions,
hub persistence, old unbraced MAPINFO syntax and dependency loading remain
unsupported.

Finishing a level opens an editable native intermission before loading the next
map. Its HUD elements, bindings and interface events are available in the HUD
designer's **intermission** screen and **Level intermission** event sheet.
Original INTERPIC/WIMAP backgrounds, level-title and WI label artwork are used
when available; otherwise native text is used. Crowded imported HUDs use a
compact six-element layout. The editable HUD budget is 512 elements, shared by
gameplay, original menus, save/load slots and intermissions. Kills,
countable items, discovered secret sectors and elapsed time are collected from
the current runtime, not invented percentages. Continue (click, Enter or Space)
follows the configured normal/secret route and carries progress; final exits
show the results before completing the campaign. GZDoom custom intermission
scripts, multiplayer tallies and animated episode travel routes are not
translated yet. Existing projects need a full reimport (or a deliberate menu
rebuild) to install the new editable menu/intermission elements; restarting the
service alone does not rewrite saved projects.

For PK3 `maps/*.wad`, filenames define logical level names even when internal
markers duplicate or differ (as in the supplied Furdoom). A custom named
campaign imports its own maps plus explicitly referenced base destinations,
not an unrelated base campaign. Classic MAPxx/ExMy replacement packages retain
the base maps they do not replace; mapless resource mods use the base campaign.
No maps are silently discarded for unsupported formats: a full-game import
fails without replacing the current project. Limits remain 512 levels (`LIMITS.levels`), 3000
shared assets, existing asset budgets and 128 MiB portable JSON. Full imports
can take substantially longer than one-map imports; dialogs allow five minutes.

#### Decompiled import cache

An import already produces the complete native project — decoded PNG images,
visual scripts, HUD and menus — so repeating that conversion for the same source
is wasted work. `server/import-cache.js` stores the finished import result under
`data/import-cache/<key>.json` and serves it on the next request:

- the key covers the source (SHA-256 of a WAD/archive, or a relative-path+size+mtimestamp
  signature for unpacked package folders), map/scope/base options, and an
  engine fingerprint built from the importer source files plus `version.ini`, so
  upgrading engine code automatically invalidates stale entries;
- hits skip package reading and conversion entirely and answer immediately;
- entries are bounded (16 files / 384 MiB by default) and pruned oldest-first,
  independently of the hit/miss counters and even when several entries must be removed;
- a corrupt, tampered or version-mismatched entry is treated as a miss, never
  as data; a read-only or full data folder silently degrades to a normal import;
- `POST /api/import/...?fresh=1` (or `{"fresh":true}`) forces a real
  reconversion; `GET /api/import-cache` reports entries/bytes/hits/misses and
  `DELETE /api/import-cache` clears it;
- the import summary in the editor states when a result came from the cache.

The cache is not a second project format: it stores exactly what the importer
returns, so cached and fresh imports are interchangeable and both are validated.
GPU preview loads only assets referenced by the current level, including indirect
sprite rotation views (front/side/back and mirrored frames). Missing referenced
images report their asset name rather than rendering an untextured white sprite.

**Play level** still launches the current map immediately. **Play game** opens
the imported game's title menu first, then New game and skill selection.
Escape or **Pause / options** opens an in-game menu without advancing gameplay;
Resume keeps the same runtime, while New game starts the campaign entry or
selected episode from scratch. Stop preview / Quit returns to the editor. Stopping while the
preview is still loading restores the Play buttons and says so, and the leftover start is
discarded rather than left to stop the next preview: both used to leave the toolbar disabled —
or the replacement preview black — for the rest of the session.

Save game / Load game pages are native editable HUD and interface events,
including original `M_SAVEG` / `M_LOADG` patches and dynamic MENUDEF
SaveGameMenu / LoadGameMenu rows when provided. Six browser-local slots retain
the current map, player/inventory, enemies, collected objects, variables,
timers, moving sectors, animation and physics state. Imported actor state travels
too — each monster's state-machine position and inventory — so a restored fight
continues instead of resetting. The weapon machine is re-entered at its Ready
state and the unsupported-action diagnostics are rebuilt rather than saved. Saving requires an active,
living game, and overwriting an occupied slot requires an in-game confirmation.
Damage sampling only records a thing that really has health, so a map with lights,
pickups or decorations — none of which carry health — never writes an unusable
sample; a save written before that guard drops such entries on load instead of
refusing the whole slot. The physics snapshot is checked against the same body set
`createPhysics` builds, which includes the imported solid actors that block the
player without a physics config of their own.
Loading restores the saved map and runtime rather than restarting the level or
only restoring inventory. Saves use IndexedDB, not localStorage; browser storage
failures are displayed on the menu and in editor status. They survive closing
the preview or reloading Studio on the same browser origin. They are not
GZDoom `.zds` files or project saves. Slots are isolated by a content identity of
the editable game, so changed/imported content cannot accidentally load an
incompatible runtime. Clearing site data removes browser-local saves.

### What a save carries when the level made things during play

A `spawnEntity` cue makes a real object: it gets the actor fields its template has (`actorResolved`,
`maxHealth`, `radius`, `height`), a rigid body when its template has one, and its own entry in every
per-object rule. It used to get none of those — the player walked through a crate a cue spawned, and
a save written while a spawned enemy was alive could never be loaded again, because the runtime's
shape check compares a saved object against its template.

The three rules that keep a written save loadable:

- **a spawned object is shaped like its template.** The shape check compares it against the
  runtime's own copy when the level placed the template, and against the project's copy (initialised
  the same way) when the cue spawned something this difficulty filtered out;
- **the save's id checks know about objects the level made.** A spawned object's sprite animation, its
  per-object rule marks and its body are legitimate, so they are matched against the saved entity
  list as well as the authored one;
- **a body's motion parameters travel with it.** `gravityScale` and `damping` are set by cues, so they
  are part of the physics snapshot; a save written before they travelled still restores, at the
  defaults it never had.

Removing an object releases what the runtime remembered about it — its per-object rule instance, the
health it last sampled and the marks of the rules that already fired for it — so a spawner that makes
and removes thousands of objects does not grow the heap for the life of the game.

The physics snapshot carries Rapier's body state, not Rapier's solver cache, so a restored game
continues a hair away from where the uninterrupted one would have been (≈0.1–0.2 map units after two
seconds of walking) and its RNG stream then desyncs. Two restores of the same save are identical, and
a jump saved mid-air resumes exactly.

Imported menu elements now sit inside a centered, fixed virtual canvas rather
than spreading across a widescreen HUD. A separate black letterbox hides the
world outside menu artwork. Gameplay HUD anchors retain their existing responsive
behavior. Full-page help artwork keeps its source proportions and has no added
heading or Back button: click the artwork or press Escape to return. Menu
navigation tracks the actual submenu ancestry, including custom screens.

For classic WAD interfaces the Options/Sound pages use that WAD's `M_*` label
and thermometer patches, including live messages, sensitivity and volume
controls. Detail now halves horizontal world-render resolution without reducing
HUD resolution. Screen size (3–11) centers a smaller world viewport; size 11
hides the classic status bar. Both support mouse clicks and Left/Right on the
selected row. Because one click on that row can hide the whole status bar, the
preview toolbar shows a **Show status bar** button for as long as screen size is 11
and the project has a status-bar element; it sets screen size back to 10 and saves
the preference, so a hidden HUD is never a dead end. These are browser-native equivalents, not software-renderer
emulation; original border textures are not yet reproduced. Missing patches
are diagnosed. Distinct
`M_OPTION` and `M_OPTTTL` artwork is preserved, not recolored to match artificially.
Available `STCFN` glyphs supply proportional bitmap lettering for generated text.
Imported ListMenu positions are no longer shifted or paginated to fit our
generic layout, and no generated heading/Back button is added to such menus.
`DefaultListMenu` / `DefaultOptionMenu` font, selector and line-spacing directives
are inherited by translated menus. FON2 font resources in WADs and packages become
embedded, proportional bitmap atlases, including kerning and transparency.
`BigFont` can resolve the game's `DBIGFONT`. Original palette colors are retained;
named color-range translations, FONTDEFS, FON1 and scripted font classes remain
unsupported and are not claimed as exact reproductions.

Classic animated skull cursors and MENUDEF `Selector` patches are editable HUD
images driven by `hudFocused` visual conditions. Mouse hover and Up/Down choose
rows; Enter activates them. Auxiliary +/- hit regions are excluded from keyboard
row navigation (`menuSelectable:false`). Identical cursor artwork is shared
across pages to stay within the editable HUD budget. Cursor animations use the
`interface` playback clock, which continues while gameplay and its HUD animations
are paused. The HUD timeline exposes both playback clocks. Imported selectors
replace the browser focus outline only when visible; editor selection outlines
remain unchanged. Arbitrary scripted menu classes still require translation.

OpenDLE-only resolution, FOV, brightness, mute and reset controls are in the
editor's **Engine tweaks**, with fullscreen on the preview toolbar, not injected
into imported menus. Global browser preferences migrate from the earlier
jump-only preference object. An explicitly authored MENUDEF setting can still
use its mapped game setting; unsupported CVARs remain diagnosed.

WAD imports reconstruct classic menus from that WAD's own `TITLEPIC`, `M_*`,
skill and help patches, with editable text fallbacks for missing artwork. WAD
`MENUDEF` lumps and package `menudef` / `menudef.txt` files are translated per
game. Supported declarations include `ListMenu`, `OptionMenu`, position/spacing,
titles, static text/patches (including centered patches), patch/text items,
submenus, supported command links, mapped sliders/options and common control
bindings. Long OptionMenus become linked HUD pages; ListMenus retain their
authored positions. Source definitions remain in
`gameMenus.sources`; diagnostics identify unsupported directives, conditional
blocks, unresolved links, commands and CVARs. Arbitrary console commands are
never executed. Nested `#include` resources are resolved in WADs and packages;
original root and included sources remain in `gameMenus.sources`. Missing
includes, cycles, excessive depth or oversized sources fail import explicitly.
Custom scripted menu classes, LANGUAGE text lookups
and the full GZDoom option/CVAR system are **not** translated yet.

### Custom SBARINFO HUD import

WAD `SBARINFO` lumps and root package `sbarinfo` / `sbarinfo.txt` now compile
into ordinary editable HUD elements and the **Imported SBARINFO** visual-event
group. The last SBARINFO resource overrides earlier resources. Nested
`#include` directives resolve resource names case-insensitively; packages also
resolve paths relative to the including file. Arbitrary include filenames are
retained when at most 1 MiB, within the existing 128 MiB package budget.
Original definitions are retained in `hud.sources`, not executed by the runtime.

Current translation supports:

- `height`, `resolution`, `statusbar normal` or `fullscreen`, `forcescaled` and
  `fullscreenoffsets`; normal coordinates use a bottom-centered virtual space
  (320x200 by default). The `monospacefonts true, "0"` mode uses fixed glyph cells.
  A normal layout takes priority, otherwise fullscreen is used. Other modes
  remain in source and are diagnosed; runtime layout switching is not implemented.
- Static `drawimage`, signed patch offsets, `center` / `centerbottom` alignment
  and negative fullscreen coordinates anchored to the right/bottom edges.
- `drawnumber` health, armor, selected-weapon ammo (`ammo1`),
  `ammo(Clip|Shell|RocketAmmo|Cell)`, corresponding `ammocapacity(...)`,
  the unparenthesized forms, `alignment(left|center|right)` and `whennotzero`.
  Untranslated Doom digit fonts use imported bitmap atlases when complete;
  custom FON2 resources retain proportional metrics and their source palette.
  Missing fonts fall back to monospace with diagnostics. Named color-range
  translations are diagnosed (Doom digit fallback uses approximate text colors).
  Values use the
  existing editable HUD `maxLength` formatting, not full GZDoom number formatting.
- Literal `drawstring` in `font, untranslated, "text", x, y` form, using embedded
  FON2 resources when present, otherwise an explicit monospace-font fallback
  diagnostic.
- Textured health/armor `drawbar`, horizontal/vertical fill and `reverse`.
  The foreground is clipped rather than stretched as the value changes.
  **Fill direction** is editable in the HUD designer (`right|left|up|down`)
  and through HUD properties in MCP. **Fill image** / `fillAssetId` chooses
  its foreground; existing `assetId` bar backgrounds retain their behavior.
- `ifhealth N` means health **at least N**, not a comparison-operator syntax.
  `ifinvulnerable`, `isselected` with a standard Doom weapon, and `ininventory`
  with a standard Doom key, weapon, backpack or ammo type compile to live
  visual conditions. Ammo quantity thresholds, `not`, nested conditions and
  `else` are supported. Unknown conditions omit both branches with diagnostics,
  never accidentally display them unconditionally.
- `drawswitchableimage` for Doom key slots (including combined card/skull
  states) and weapon slots produces live, editable inventory-dependent images.
  `gamemode` branches evaluate for the engine's singleplayer runtime; this
  does not introduce multiplayer support.

Limits are 1 MiB per source, 2 MiB expanded definitions, 64 source resources,
16 include/block levels and 4096 parsed commands, plus existing HUD/event/asset
limits. Malformed syntax and unresolved includes fail import. Unsupported
drawing commands/options emit source/line diagnostics. A missing supported
statusbar block is explicitly diagnosed before classic-HUD fallback; an
intentionally empty supported block stays empty.

This is **not full SBARINFO or scripted-interface compatibility**: additional
inventory types, other dynamic icons, mugshot commands, inventory bars, popups,
translations, custom FONTDEFS, numeric flags/interpolation, other game families,
HUD mode switching and ZScript statusbar/menu classes remain to be implemented.
The classic HUD's existing reconstructed mugshot/inventory behavior is unchanged
when no custom SBARINFO is selected. Existing saved projects are not rewritten;
reimport to translate newly supported definitions.

### Menu and gameplay editing

Menus are ordinary HUD elements with an editable **Game menus** event sheet,
not a separate hard-coded HTML overlay. Its `interface` phase runs while the
title, pause or settings screens are active; gameplay sheets do not. In the
HUD designer choose **Game / menu screen** to edit a page. Adding or duplicating
an element there also creates editable visibility events. `gameScreen`,
`setGameScreen`, `startGame`, `quitGame` and the settings/binding/fullscreen
actions are available in the event editor and MCP. `game_menu_install` adds
fallback menus explicitly to an older project; `hud_element_add(screen:...)`
attaches a new element to a menu. The bounded event budget is 2048 rules.

Live options include effects/music volume, mute, sensitivity, invert Y, field
of view, render resolution, brightness, messages, always-run and key bindings.

**Render resolution** (`renderResolution`, `shared/render-resolution.js`) is the
selectable internal resolution the renderer draws at; the canvas is then scaled
by CSS to fit its panel. `display` renders at the panel's real pixel size with
the device pixel ratio capped at 2 — the sharpest option and the default, since
the game previously rendered a fixed 800×450 buffer however large the window
was. A preset (`1280x720`, `1600x900`, `1920x1080`, `2560x1440`, `3840x2160`)
fixes the vertical resolution and keeps the panel's aspect ratio instead of
stretching. The legacy `resolution` scale multiplies the result (0.5–1.5×, so
1.5 supersamples) and classic low detail still halves horizontal resolution; a
buffer smaller than the panel is upscaled with `image-rendering: pixelated`.
The editor preview follows the same policy, so imported models and artwork are
inspected at the resolution the game runs at.
**Overall sound level** (`masterVolume`) scales every sound effect and the
soundtrack on top of the project's own effect and music volumes: the Web Audio
player multiplies both gains, `muted` still wins, and 0 is silent. It is stored
with the other engine tweaks in `localStorage`, so it survives a reload or a new
session, and it overrides the imported project's saved volume when either preview
starts.

The editor's **Engine tweaks / Enable jumping** is enabled by default, independently
of the imported WAD or PK3. Space requests a normal grounded physics jump; E uses
doors and switches. Disable jumping for classic no-jump movement. Jumping can
bypass intended map puzzles and cannot escape arbitrarily deep pits or pass
through solid walls/low ceilings. The Input visual sheet contains the editable
Space-to-`jumpPlayer` rule; the user setting gates jump requests, not gravity.
Engine tweaks is an editor section, not an imported in-game menu. Its choice
persists for all projects in this browser and overrides the game's saved jump
setting when launching either preview mode. In-game Reset settings does not
reset this engine override.

`setting("volume")` and other typed setting expressions can drive ordinary
HUD-property actions (for example, the imported thermometer marker positions).
HUD bitmap fonts optionally retain proportional `widths` and `spaceWidth`;
`imageRepeat: "repeat-x"` tiles an imported thermometer strip without stretching
its individual pixels. These remain portable HUD properties, editable in the
designer and through MCP. `rebuildGameMenu` replaces only menu-owned elements and
the Game menus sheet; callers must validate the result and obtain confirmation
before replacing authored menu edits. Saved projects are not automatically
rewritten on load.
Render resolution scales the drawing buffer from 0.5x to 1.5x in both windowed
and fullscreen previews; the world and weapon stay above the reserved HUD area.
Rebinding swaps occupied keys rather than creating ambiguous duplicates.
Settings persist per project title in this browser's local storage and are
separate from authored project defaults. Fullscreen depends on browser
permission; embedded-browser restrictions produce an explicit message.
Music volume applies to every imported track: Doom MUS/MIDI is synthesised in the
browser (see Level music) and package WAV/OGG/MP3 plays through the same graph.

New game selects retained single-player skill placement flags, with reduced
incoming damage on skill 1 and doubled positive ammo grants on skills 1/5.
Skill 5 is **not yet exact Nightmare**: fast actor states and monster respawn
remain unimplemented. Other compatibility settings are not presented as if
OpenDLE could honor them.

### Level music

Doom soundtracks are stored as MIDI (`MThd`) or Doom MUS (`MUS\x1a`) lumps, not
as playable audio. OpenDLE imports every music lump as a `music` asset (bounded:
2 MiB per track, 32 MiB total, 128 tracks) and synthesises it in the browser:

- `shared/music.js` parses MIDI (variable-length deltas, running status, tempo
  map, program changes, note pairing) and MUS (140 Hz ticks, controller/program
  events, percussion on channel 15), returning one normalised score of timed
  notes with General MIDI families and a loop length. SMPTE-timed MIDI and
  arbitrary SysEx are rejected rather than guessed. MUS is read the way GZDoom's
  player reads it: the descriptor's bit 7 marks the last event of a tick and only
  those events carry a variable-length delay, a note byte with bit 7 set is
  followed by a velocity byte (otherwise the channel keeps its last velocity), and
  a bar line (`0x50`), score end (`0x60`) or the unused `0x70` all stop playback.
  MIDI channel events merge chronologically across tracks; overlapping notes retain
  their own program and release, held notes close at song end, and trailing rests
  remain part of the loop length.
  Reading a delay after every event — the original bug — swallowed the next event's
  descriptor and made every Doom II MUS track either run millions of ticks past its
  length or look unsupported, which is why `Doom2.wad` imported 35 tracks and played
  none of them. A `MUS\x1a` signature is also searched for in the first 32 bytes, as
  Doom's own loader does for sloppy WADs. A tempo map keeps one mark per
  distinct tick, so a file that changes tempo twice on tick 0 (six of Freedoom's
  35 tracks do) still parses instead of throwing mid-song.
- `public/music-player.js` schedules those notes on the Web Audio graph with a
  small per-family oscillator patch (attack/decay/sustain/release plus one
  harmonic) and filtered-noise percussion. It schedules a 1.5 s lookahead window,
  loops the score, caps concurrent voices, and never spins when a note lies
  outside the window. A stalled tab used to make the scheduler catch up by playing
  every overdue note at the current time, which is audible as one loud chord when
  the game resumes; lateness beyond 0.25 s now drops the backlog and re-anchors the
  timeline to the audio clock (and notes more than 0.05 s late are skipped), so a
  freeze costs a moment of silence instead of a bang. The scheduler counts both
  events for diagnostics.
- Track choice: `MAPINFO` `music = "D_XXX"` wins, then the lump named after the map
  (`D_<mapname>`, ZDoom's default), then the classic Doom II table (MAP01
  `D_RUNNIN` ... MAP32 `D_ULTIMA`) or the level's own `D_E<e>M<m>` lump with a
  fallback to `D_E<e>M2`. A WAD that ships a soundtrack but declares nothing for a
  custom map name gets a stable placeholder track and a report line saying exactly
  what did not match, instead of a silent level:
  "No music is declared for level FURDM05: MAPINFO has no music entry, the map name
  is not MAPxx/ExMy and none of D_FURDM05 / D_RUNNIN exists in this WAD ...".
  `shared/game-levels.js` stores the resolved track on each level, so every map of
  an imported campaign plays its own music and the selection survives level switches
  and saves.
- Volume and mute follow the existing Music volume setting; music is independent
  of sound effects and is disposed with the preview.

Verified: every `D_*` lump of `Doom2.wad` (MUS) and `freedoom2.wad` (MIDI) parses —
Doom II's `D_RUNNIN` to 4931 notes over 230 s with no silent gaps, Freedoom's
`D_RUNNIN` to 1361 notes over 133 s — and a browser preview schedules oscillators
for the current level.

The editor status line reports the soundtrack on start ("Music: D_RUNNIN") and
names the cause when nothing plays: no music assets in the project (reimport
needed), a score that failed to parse (the parser message is shown instead of a
misleading "not embedded"), a requested track that is not embedded, or a music
volume of 0. Silent music is therefore diagnosable without a console. Importing
soundtracks is not sample-accurate OPL emulation: instruments are approximations,
and pitch bends, vibrato and tracker effects are not emulated.

**Sprite anchoring** does not depend on `THREE.Sprite.center`: the artwork's own
left/top offsets are converted into a position shift by `spriteAnchor`
(`shared/sprite-anchor.js`), with the centre fixed at its default. A material that
keeps the default centre then cannot draw a monster half-sunk in the floor — which
is what imported monsters looked like while the editor drew them correctly. The
first enemy sprites of a session also log their placement numbers (asset, anchor,
floor, drawn bottom) under a `render` category, so a playtest report of "halfway in
the ground" is answerable with figures.

### Actor height

Actors that are not rigid bodies (every imported monster by default) live on the
sector floor: `settleGroundActors` runs once per tic after projectiles and pushes any
actor whose `z` ended up inside the floor back onto it, the way GZDoom's
`P_ZMovement` does. Spawn spots, `Thing_Spawn`, scripted teleports and lowering
platforms can all leave a stale height behind, and a sprite anchored there is drawn
half-buried in the floor. The correction is recorded (`state.groundCorrections`) and
the playtest log names the first actor and how far under it was. Rigid bodies are
skipped because Rapier already rests them, and an actor above its floor is never
pulled down. `Thing_Spawn` now reads the *sector* floor under its spawn spot
(`sectorFloorAt`) instead of the spot's own height, so a spot that was raised earlier
no longer spawns actors inside the ground.

### Actor translations

A DECORATE/ZScript `Translation` repaints an actor's sprites by remapping palette
colours (`128:151=80:111`), collapsing a range onto one colour (`208:223=1`) or
mapping direct RGB (`0:15=[0,0,0]:[255,255,255]`, a gradient across the range; the
commas inside a colour do not split entries). Sprites are decoded with the game's palette at import, so
`shared/translation.js` turns the specs into a colour lookup and the importer bakes
translated copies of the affected frames as ordinary editable image assets. A
placed actor gets its own translated clips, because the same sprite prefix may
also be used by an untranslated actor; an actor that only ever spawns (a
projectile or effect) has its own `clip_actor_*` clips repainted in place.
Translations whose text this parser cannot model are reported by spec instead of
being guessed, and a numeric or named translation is resolved through the game's
`TRANSLATION`/`TRNSLATE` table (the number indexes it, one-based) or reported as
undefined. Actors are repainted only when their sprites were imported, which
today means placed things and weapons: a spawned-only actor whose sprites are not
in the project has nothing to repaint yet.

DECORATE and ZScript class names are case-insensitive, so parent lookup folds
case; `ACTOR FURFireBall` is a valid parent for `FURFireball2`, and without the
fold the child lost every inherited flag and state.

### Actor state sprites

Monsters and projectiles used to draw from artwork the importer happened to load
for a map thing, HUD element or weapon, animated with hardcoded classic letter
tables. Now the actor's own state frames decide both: the importer loads every
sprite lump the states of the level's actors name — placed things, the weapon
slots, actors named in action arguments and every missile actor whose art exists,
so a mod's fireball or summoned monster has frames at all — and
`installActorSpriteStates` builds each placed actor's `stand`/`walk`/`attack`/
`pain`/`death` clips from its `Spawn`/`See`/`Missile`/`Melee`/`Pain`/`Death`
states. Frames the game does not contain are reported once by name
(`TNT1A`, `####`) instead of silently collapsing a clip.

The actor runtime then keeps the sprite in step with the state machine. The
sprite rules that switch a monster between stand, walk and attack belong to the
scripted enemy AI, which an actor-driven monster never runs, so without this an
imported monster held its spawn frame forever — visible only once the frames
became faithful.

### Enemy behaviour

Imported monsters run their own state machines, so fidelity comes down to the
action functions and the decisions around them. `shared/actor-runtime.js` and
`shared/combat.js` now implement the parts Doom's AI actually depends on:

- **Targets and infighting.** A monster remembers who hurt it (`entity.targetId`),
  so a stray rocket that clips an imp turns it against the shooter instead of
  leaving it glued to the player. `A_Chase`, `A_FaceTarget`, melee, hitscan and
  missile attacks all aim at that target, `A_AlertMonsters` wakes everything in
  earshot, and `NOINFIGHTING` actors ignore the switch.
- **Pain.** Damage rolls the actor's `PainChance` (0-256) and enters its `Pain`
  state, playing the pain sound and clearing `ReactionTime` so the monster can
  answer at once. A corpse never flinches, and a killing blow removes the body.
- **Sight.** `P_CheckSight` is a trace from eye to eye — Doom's eye is
  `z + height - height/4`, so a monster on a lower floor sees over a step only when
  the sight line clears its top. Doom has **no sight radius at all**: a monument
  notices a player across a courtyard as readily as one in the next room, and what
  keeps a monster's vision short is that every wall, ledge and shut door between
  them blocks the trace. The two-sided line is what does the work: the sight only
  passes while the opening between the two sectors covers the height at which the
  trace crosses it, which is why a shut door, a raised step and a lowered ceiling all
  hide what is behind them. `A_Look` looks for a player only, inside a 180-degree
  cone, unless the actor has `LOOKALLAROUND` (or the target is within `MELEERANGE`);
  `AMBUSH` monsters ignore gunfire and wake only on sight. A noise reaches a monster
  through the sector flood `P_RecursiveSound` describes — any distance through an
  opening, stopped by a shut door — not through a radius.
- **Chase decisions.** `A_Chase` checks `P_CheckMeleeRange`
  (`64 - 20 + radius` **and** line of sight), then
  `P_CheckMissileRange` (sight first, then the distance roll, with the archvile's
  896-unit limit, the revenant's refusal to fire up close, and the cyberdemon,
  spider and lost soul halving the distance), before moving — so a monster with a target it can no
  longer see stops firing instead of emptying its attack states into the wall in
  front of it. A blocked monster turns through the eight compass directions before
  reversing, which is what makes it round corners. A walker also refuses any step
  whose body box would span a floor more than `MaxDropOffHeight` (24) below the one
  it stands on, and one already hanging over such a ledge turns away from it instead
  of over it (the turn-around rule is waived for that one step, GZDoom's
  `MF5_AVOIDINGDROPOFF`) — without it every imported walker walked off MAP01's
  64-unit ledges. `MF_JUSTHIT` makes a monster that
  was just hurt answer with an attack whatever the roll says.
- **Flying monsters.** `MF_FLOAT` is read off the actor when the object is resolved
  (`entity.floating`, overridden by any `A_ChangeFlag` override on the instance), and
  `moveEnemy` treats those things the way `P_Move` does: they ignore the 24-unit floor
  step in both directions, need only the air they occupy rather than a room they fit
  in, and are never snapped to the sector floor — the teleport that pinned them to the
  ground was why a Cacodemon walked instead of flying. While the target is under them
  (`dist < delta*3`) they rise or sink at Doom's `FLOATSPEED` (4 units a tic) towards
  its middle, stopping at the floor under them and at the ceiling above them, which is
  what makes them lift over the ledge they are chasing you across. A monster whose
  actor has `NOGRAVITY` but not `FLOAT` still hangs where it was placed, as in Doom.
- **Same damage rules everywhere.** Player hitscan, monster hitscan, projectiles,
  explosions, radius damage and the BFG spray all go through `hurtActor`, so
  infighting, pain and death behave identically whoever caused them. Specials and
  ACS (`Thing_Damage`, `DamageThing`, `Thing_Destroy`, `DamageActor`) use it too, so a
  monster they kill leaves a corpse that no longer blocks.
- **Target checks.** `A_JumpIfCloser` measures the 2D distance (and, unless `noz`, the
  vertical gap) to the actor's target, `A_JumpIfTargetInLOS(label, fov, flags,
  dist_max)` needs a clear line of sight to it (0 means no limit), and
  `A_JumpIfInTargetInventory`/`A_GiveToTarget` read and fill the *target's* inventory.
- **Inventory actions.** `A_JumpIfInventory`/`A_JumpIfInTargetInventory` with amount 0
  need the item at its `Inventory.MaxAmount` (1 by default), and an item that is not
  held never jumps. `A_GiveInventory` gives one when the amount is 0 and stops at the
  item's `MaxAmount`; `A_TakeInventory` without an amount takes all of it. Conditional
  jumps read only their label argument, so a trailing pointer (`AAPTR_*`) is never
  taken for a second label. `Weapon.AmmoUse 0` fires without spending ammo.
- **Spawning.** `A_SpawnItemEx` offsets and velocity are relative to the spawner's
  facing — x forward, y to the right, plus its own angle argument — unless
  `SXF_ABSOLUTEPOSITION`, `SXF_ABSOLUTEANGLE` or `SXF_ABSOLUTEVELOCITY` say otherwise.
  `A_SpawnItem(class, distance, zheight)` spawns that far ahead (0 meaning both radii)
  and that high. A projectile faces the way it flies. `A_KeenDie(tag)` opens the
  tagged doors once no other living Keen remains, as `Door_Open(tag, 16)`; it kills
  nobody.
- **Monster-blocking lines.** Lines flagged `BLOCKMONSTERS` (binary flag 2, UDMF
  `blockmonsters`, `SetLineMonsterBlocking`) stop a monster step that would cross or
  close in on them while leaving the line open to players.

One parser bug mattered even more than those: `A_Jump(128, "Missile")` lost its
chance argument because only word/string arguments were stored, so **every**
imported jump fired unconditionally — half of the 899 jumps in the shipped
Furdoom actor table (444 of them) had no first argument. Attack choices, pain
reactions and death variants now branch as authored. Saved projects keep the
actor tables they imported, so a project imported before this needs **Reimport
WAD with gameplay** to pick up corrected state machines.

Still approximate, in order of impact: monsters have no collision body of their
own, so they do not block the player or each other; `A_JumpIf` evaluates numbers
but not full DECORATE expressions such as `health < 30`; weapons still run only
their own action switch, so a weapon that branches with `A_Jump` keeps its first
path; monster dodging, `A_VileChase` corpse raising and nightmare respawning are
not implemented.

### Morphs

`A_Morph`, `A_UnMorphActor`, `A_UnMorph` and the ACS `MorphActor`/`UnMorphActor`
builtins turn a thing into another actor class. `shared/morph.js` keeps the
entity object, its id and its physics body and swaps what the actor runtime
drives: the class, the health ceiling (scaled so a wounded imp stays wounded),
radius and height, and the sprite clips, which are rebuilt from the new actor's
own states. What was replaced — class, health, bounds and clip bookkeeping — is
kept on the entity so an unmorph restores it, and a corpse is only restored when
the call forces it, as GZDoom does. `duration` counts Doom tics, matching the
action and ACS signatures; 0 morphs until something unmorphs. A player has no
class state machine here, so a player morph changes what the engine models
(health and the equipped weapon) and restores both on expiry. Like `P_MorphPlayer`, an
already-morphed player refuses a second morph, so the restore keeps the original stats. Timed morphs tick
in `stepRuntime` and the state rides along in save games.

The limit is that a morph does not change an actor's DECORATE behaviour beyond
that: flags, attacks and inventory are those of the original thing's runtime
entry where the two differ.

### Camera textures

`ANIMDEFS cameratexture NAME W H [fit] [worldpanning]` reserves a drawable
surface, and `SetCameraToTexture(tid, NAME, fov)` points it at a camera thing.
`shared/cameratextures.js` parses the declarations (later duplicates replace
earlier ones) and `bindCameraTexture` resolves a tag and name to
`state.cameraTextures`, which is saved with the game. The importer turns each
declaration into an editable texture asset whose pixels are a neutral placeholder,
so nothing has to know about cameras until a script binds one, and it reports the
declarations once per import.

`public/render.js` creates two render targets per declared camera (eight at most)
and renders the bound camera's view into one of them before the main pass,
pointing the asset's materials at the other; the pair alternates each frame
because a pass may not sample the surface it draws into, and swapping a material's
map is a uniform update, not a recompile. `fit` stretches the view over the
surface. A camera whose render throws reports through
`canvas.dataset.cameraTextureError` once instead of failing the frame.

### Classic weapons for a plain WAD

A WAD imported without gzdoom.pk3 had no weapon actors, so the player's guns fell
back to the scripted firing rules in Engine/Weapons — a fixed table of tic costs
and damage dice that could never behave like the game. The built-in classic table
now carries Doom's nine weapons, its nine projectiles and the three decorative
actors the native actions spawn, all with their real GZDoom frames, durations and
action functions. `installEngineScripts` already refused to generate scripted
weapon rules when the project has a weapon actor, so installing them is all that
was needed: a plain WAD import runs Doom's own Ready/Select/Fire/Flash machines,
and the projectiles bring their own explosions, spray and homing.

Because those weapons are actors, the trigger has to be consumed where GZDoom
consumes it — inside `A_WeaponReady`. The engine used to short-cut this by
re-entering Fire from outside the state machine whenever the trigger was held and
the weapon was ready; with real Doom states that fired every tic or two and spent
a whole clip in under a second. `A_WeaponReady` now starts Fire when the trigger
is held, `A_ReFire` decides refiring (that is what its frame duration means), and
`weaponTic` stops advancing the tic that a frame action jumped away from, so the
frame after a jump is not skipped. Measured cadences from the states: pistol 14
tics per shot, chaingun 4, shotgun 27, super shotgun 55 for two shells, plasma 4,
rocket 20, BFG 40 for forty cells, fist 22 and chainsaw 8 with no ammo at all.

`classFamily` also recognises the engine's base classes by name (`DoomWeapon`,
`HereticWeapon`, `DoomPlayer`, `BasicArmor`, …). Previously it only walked the
class chain, which needs gzdoom.pk3 to define those parents; without it a mod
whose weapon inherits `DoomWeapon` was not a weapon at all and never fired.

### Missiles and their own states

An imported projectile used to be a moving sprite with a damage number: its
`Spawn` and `Death` states were copied into flight and impact clips, and nothing
in them ran. Doom runs those states on the missile itself, and that is where a
missile's behaviour lives, so `projectileTic` in `shared/actor-runtime.js` now
keeps a state machine on each live projectile (`actorState`, saved with the game)
and `stepProjectiles` advances it at 35 Hz beside the flight update. Frame actions
run with the projectile as `self`, which is what makes the rest of this work:

- **Trails.** A missile whose states call `A_SpawnItemEx` (the steam spitter, the
  fart gun, modded plasma) leaves its particles. Decorative actors named that way
  become animated effects with the velocity and offsets the state passed; an actor
  that is `COUNTKILL` or a lost soul still spawns as a real fightable thing.
  Effects drift while their clip plays and are dropped when it ends. Their clips
  are built when the runtime starts, because the renderer reads the clip list once
  and a missile's first trail must already have artwork.
- **`A_Tracer`.** A homing missile turns 16.875 degrees toward the thing it was
  fired at, at most once every four of its own tics, and slews its climb by an
  eighth of a unit per tic, ported from GZDoom's `A_Tracer2`. It also leaves the
  smoke the vanilla tracer does (`BulletPuff` plus `RevenantTracerSmoke`).
  `A_Tracer2(angle)` runs the homing step directly.
- **`A_BFGSpray`.** On the BFG ball's `Death` state it sweeps 40 rays over a
  90 degree cone (1024 units, args: spray class, rays, damage rolls, spread,
  distance, vertical range, fixed damage) from whoever fired, and each target a
  ray reaches takes that many rolls of 1..8 damage plus the spray actor at its
  feet. Several rays can strike one target, as in GZDoom.
- **`A_Explode`.** A rocket or barrel explodes from its own `Death` state instead
  of an invented splash radius, so a projectile that does not call it does not
  explode. Monster projectiles therefore no longer carry a fake splash of their
  own damage. As in `P_RadiusAttack`, the blast only reaches what the explosion
  point can see, so a wall or closed door shelters whatever is behind it.
- **`A_FireCustomMissile` / `A_FireProjectile`.** The class the mod names is
  spawned with that actor's damage, speed, artwork and states — no placeholder —
  honouring `angle`, `useammo` (a `false` third argument spends nothing),
  `spawnofs_xy` (fired from beside the player), `spawnheight`, `pitch` and
  `SXF`-style `+SEEKERMISSILE` lock-on. A weapon that names a class the project
  does not contain fires nothing and reports the name in the playtest log instead
  of faking a shot.

Two limits worth stating: a missile's `RenderStyle Add` and `Alpha` are still not
applied to its sprite (an imported plasma ball is drawn opaque), and the spray
runs where the ball lands rather than sixteen tics into its death animation.

Import side, one bug made all of this look smaller than it was: a frame line that
put a flag before its action (`STEA A 2 Bright A_SpawnItemEx(...)`, which is how
vanilla and every mod write them) lost both the flag and the action. The ZScript
state parser now peels flags on either side of the call; Furdoom's projectile
states went from no actions to their real `A_SpawnItemEx` and `A_Tracer` calls.

Packed state lines parse the way GZDoom reads them: a label may share its line with
the first frame (`Spawn: POSS AB 10 A_Look` in DECORATE), and a flow keyword may be
followed by more states (`PACK A 4; Loop; See: PACK B 4;` in ZScript). Before, the
DECORATE tokenizer swallowed the label's colon and the whole block lost its states.
`Goto Super::See` jumps into the *parent's* See sequence, even when the class
redefines See: the compiler appends the parent frames under a `Super::See` label.

### Sky changes

ACS `ChangeSky(sky1, sky2)` names the sky a level should show. `shared/sky.js`
records the request on the runtime state (`skyRequest`, saved with the game) and
resolves a name to an image asset by name, case-insensitively; any sky, texture
or image asset qualifies, as in GZDoom, where a wall texture is a legal sky.

`public/render.js` builds the sky through `buildSky` instead of inline setup, so a
request is applied on the next frame: when a panorama is already on screen it
swaps the sampler image (and re-sets the material up, which reuses the cached
pipeline), and it only rebuilds the sky when nothing was drawn at all — a solid
colour, or a six-face skybox that the named texture replaces. The projection
stays the project's own sky mode, so a Doom sky keeps its Doom mapping. The
second name only concerns sectors flagged `sky2`, which this engine does not
model; it is recorded for diagnostics rather than drawn. A name with no matching
image reports through `canvas.dataset.skyError` once instead of failing the
frame, and the applied name is visible in `canvas.dataset.sky`.

Classic `SKYn` textures are imported whether or not the current map uses them, so
a script can switch to any of them; every sky image also travels with each level
in a full-game import rather than only the one the map starts with. Edits to the
sky in the editor now show up without reloading the preview, because the same
builder runs when the environment changes.

### Sound names and SNDINFO

DECORATE and ZScript states never name a sound file. They name a logical sound
(`grunt/sight`, `weapons/pistol`), and SNDINFO maps that onto a lump — sometimes
through a `$random` group of several. `shared/sndinfo.js` parses the format
(`$alias`, `name lump`, `$random` groups, `$playersound`, `$playersounddup`
chains; other commands are ignored) and the importer compiles the tables from the
game's own SNDINFO files, the base IWAD's `SNDINFO` lump and gzdoom.pk3's shared
and per-game filter tables into `project.soundAliases`. Later definitions replace
earlier ones outright, so a mod that redefines `grunt/sight` does not keep the
vanilla random group.

Random groups may span lines. Block comments are removed before line parsing, so
commented mappings cannot override live declarations.

The table is a game-wide shared value (one copy per campaign, like the actor
table). A small built-in vanilla table ships with the engine, so a project
imported before SNDINFO support — or one whose game has no SNDINFO at all — still
resolves the standard monster and weapon sounds without being reimported. The
audio player resolves names case-insensitively, expands groups to the first member
that actually exists in the project, and reports an unknown name once instead of on
every encounter.

### Frame performance and stall fixes


The intermittent 1-5 second gameplay stalls were shader compiles, not geometry
cost. Three.js compiles a program the first time a material is drawn, and doors,
lifts and lowering floors reveal upper/lower/middle textures that only exist once
they move, so the first door opening compiled programs mid-game (measured 857 ms
for one sector height change; the same change afterwards 4.8 ms). `shared/sectors.js`
now exposes `surfaceMaterials()`, which enumerates every surface a level can ever
show, and `public/render.js` builds and `compileAsync`s those materials in the
warm-up scene; projectile materials are pooled and prewarmed the same way. The
same change now costs about 12 ms.

Per-frame work was also reduced: sorted sprite-clip/asset maps replace linear
`find` scans (`spriteView` 0.73 -> 0.044 ms/frame on a 576-sprite fixture),
`sectorAt` uses a uniform grid (1.92 -> 0.168 ms/frame across 513 entities), and
`public/hud-view.js` only writes a style, class, label or DOM attribute when the
computed value actually changes instead of rewriting every element every frame.

A second pass took the editor and the simulation down further. Measured on the imported
888-rule project in the browser, before and after:

| step | before | after |
|---|---|---|
| editing anything (click to screen) | 2.3-2.9 s | 0.04-0.2 s |
| clone for an edit | 170-450 ms | 15-40 ms |
| validate (interactive) | 200-500 ms | 20-60 ms |
| rule evaluation per frame | 1.18 ms | 0.67 ms |
| full 32-level import | 19.6 s | 8.1 s |

What was wrong and what changed:

- `structuredClone` was used for every edit. It is several times slower than a plain
  recursive copy for this shape of data, and it copied the 4.6 MB actor table only for
  the caller to overwrite it (`cloneProjectForEdit`). Actor edits now ask for a real
  copy; everything else shares the table, as `game` and `assets` already did.
- The actor index was a **hidden own property** of the project, so `structuredClone`
  walked the whole index of every imported actor on each edit. It lives in a WeakMap.
- The rule list was signed by object identity, so *any* edit (renaming the project,
  moving a wall) rebuilt ~900 rule cards. The signature compares rule *content* now,
  which costs a millisecond; the card builder also stopped scanning every rule per card
  for siblings, sheets and groups, and clones one prepared option list instead of
  creating tens of thousands of `<option>` nodes.
- Validating a project ran a `[A-Za-z0-9+/]+` regex over every embedded data URI (tens
  of megabytes per edit) and a `filter` over all assets per sound. Both are O(1) per
  asset now, and the actor table is screened once per table object in interactive mode.
- Importing rebuilt the whole lump-name list for every sprite lookup (quadratic in
  lumps) and repeated game-wide notices for each of 32 levels (433 report lines, many
  identical). Lookups are grouped by sprite prefix; identical notices are reported once.
- The rule tree (parent/child map and the roots per phase) is compiled once per edit
  instead of four times per frame; commands known to contain no expression are not
  scanned again; entity lookups use a per-frame id/type index; a for-each rule reuses
  one instance per object; the ACS VM is no longer snapshotted every frame (it is
  captured on demand through a `scriptState` accessor); `crossedWalls` does nothing for
  a stationary player, and the fallback movement map is only built without physics.
- The HUD compares layout fields directly instead of building a template string per
  element per frame, caches the authored visual key per element, and no longer scans the
  element list per node per frame to find the focused menu row (that was quadratic on
  imported menus). The canvas box comes from a ResizeObserver instead of a per-frame
  `getBoundingClientRect`, which avoided forcing a layout after the HUD's DOM writes.

`compileAsync` projects a scene exactly like a rendered frame, so on its own it
only builds pipelines for what the spawn camera can see and skips invisible
objects; the warm-up scene of 1x1 quads at the origin was usually outside that
view, which left the rest of the world to compile the first time the player
looked at it. `shared/render-warmup.js` forces culling and visibility off for the
warm-up pass and restores exactly what it changed, so every pipeline exists
before the first frame.

Everything above measured only what the renderer's `render()` call could see, so a
pause in the physics step, the audio mixer, the HUD update or the browser itself (garbage
collection, layout, an image decode) never showed up in a report — `stalls: 0` alongside a
two second freeze looked like nothing happened. The preview loop now times each section of
the frame (`step`, `audio`, `render`, `hud`) into a `createFrameBudget` and logs a
`Preview frame took N ms` entry whenever the worst frame gets worse, carrying the section
breakdown. A `PerformanceObserver` for `longtask` covers the parts no frame code can see and
logs `Long task blocked the preview for N ms` with the browser's attribution. Both numbers,
plus `frameWorstMs`, `slowFrames`, `slowestFrame` and the long-task totals, are in the
`Preview stopped` entry of every playtest log, together with the JS heap size and
whether the page was hidden at the time (a suspended tab freezes the loop mid-frame and
charges the frozen wall time to that frame, which otherwise reads exactly like a stall in
the code).

A frame that stalls inside the simulation only says "step", so `stepRuntime` also times
its own stages (`interface`, `hud`, `sectors`, `use`, `rules`, `physics`, `afterRules`,
`actors`, `projectiles`, `effects`) and keeps the breakdown of the slowest step, reported
as `stepStages` next to the frame. That is how a 3417 ms frame in a real playtest was
attributed to `step: 3378` rather than to the renderer, and how the next one was narrowed
to the interface/hud part of the step. The stages live in the per-state cache and are
exposed through a non-enumerable `state.slowStep` accessor, so they never reach a save
file; `state.stepTotals` carries the mean and peak of every stage for a whole session,
and `state.stepReportMs` lowers the reporting threshold for a diagnostic run. A slow frame
also reports `heapBefore`, the JS heap it started with: the same frames came back with
every stage at zero milliseconds, which is what a collection or a descheduled tab looks
like, not work this code did. The engine itself measured 0.4 ms per simulation step on
Doom II MAP01 over 7200 frames, with no stage above 2 ms, so the remaining pauses are
outside its arithmetic.

The preview also carries less of the project: a running preview can only ever play the
active level, and a level change builds a fresh snapshot from the editor project, so the
other levels' `data` and `assetIds` are dropped from the snapshot. On an imported game
that is 22.5 MiB of the 44 MiB document, duplicated into a second copy that the
collector had to walk for every edit of the running level.

The first real report also named the allocation problem behind such pauses.
`geometryDistance` rebuilt its id-to-sector map on every call and built a two element
array per sector for the ceiling pass, and a chasing monster calls it for up to nine
directions per frame, so a level with a hundred monsters produced hundreds of thousands
of throwaway objects per frame; `moveEnemy` added candidate arrays, a `Set` and an entity
spread on top, `runEvent` built a rule/owner key string for every rule of every frame even
though only one-shot rules need it, and `crossedWalls` allocated two intermediate arrays
per frame. All of it is gone: the sector map is cached per sector array, the search order
is a constant table, the rule key is built on demand and only one-shot rules are recorded
as fired. On Doom II MAP02 that is 86 -> 64 collections and a 159 -> 121 MiB heap over 3600
steps, and 11% less simulation time.

A running game's state is reachable from the page as `opendlePreviewState()`, so a report
about something on screen can be checked instead of guessed at —
`opendlePreviewState().playerStats.invulnerable = 30` puts the sphere's tint on screen,
`opendlePreviewState().feedback.damageCount = 40` puts the red of a hit on it, and
`canvas.dataset.powerups` names the clocks that are running.

Opt-in counters (`canvas.dataset.perfCounters = 'on'`) expose `frameMs`,
`frameMaxMs`, `frameStalls`, `worldRebuildMs`, `worldRebuilds`, `playerPosition` and
`playerSpeed`; `preview.perf()`
returns the same numbers plus `slowFrame`, the breakdown of the worst frame:
`update` and `draw` milliseconds, the last world rebuild, the geometry rebuild
count, the pipeline/texture/geometry totals and the JS heap size (Chromium), so a
pause with little update or draw work inside it reads as a collector pause. A playtest log entry for a stall
carries that breakdown, so a report says which phase was slow instead of only how
long it took. The render buffer also ignores changes of eight pixels or less, so a
scrollbar appearing or a fractional layout cannot reallocate the drawing buffer
every frame.

`playerPosition` and `playerSpeed` exist so a movement change can be *measured* in the running
preview instead of judged from a recording: hold a key from outside the page and read where the
player went. The speed is the achieved one, read off the momentum — under Half-Life movement
`state.motion` is the speed the model asks for, and it keeps asking while pressed into a wall.

Remaining known hotspots, in order: HUD DOM updates for very large layouts,
`syncWorld()` rebuilding a moving-sector trimesh on each world revision, sector
advance allocations, and JSON `pairKey` collision keys. Measured on Doom II MAP01, a
collider rebuild is not one of them: the static mesh costs 2.7 ms and the dynamic
moving-sector mesh 0.1 ms, so opening a door cannot be the source of a stutter.

### The Shader Engine: a pass stack from the book

`project.postFx` holds an ordered stack of full-screen passes ported from *3D Game
Shaders For Beginners*: `{ enabled, passes: [{ kind, enabled, params: {...} }] }`. The
catalogue, the parameter ranges, the presets and the validation live in
`shared/post-fx.js`; `public/post-fx-pass.js` compiles the enabled passes into one TSL
node graph, in stack order, each pass reading what the one before produced.

The renderer draws the level into `postTarget` — a HalfFloat target with a depth
attachment — instead of straight to the canvas whenever the stack has a pass, then draws a
full-screen quad whose `colorNode` is the chain. Three details cost real debugging and are
worth keeping in mind:

- **The depth attachment has to be resized by hand.** `RenderTarget.setSize` does not touch
  a depth texture in this build, and a colour attachment larger than its depth attachment
  is an incomplete framebuffer: every frame came back empty and black.
- **The quad must not sit on a camera near plane of zero.** `OrthographicCamera(-1, 1, 1,
  -1, -1, 1)` puts the plane at z=0 inside the frustum; with `near = 0` it was clipped and
  the canvas showed only the clear colour.
- **The overlay pass clears.** `drawWorld()` leaves `autoClear` off so the weapon and
  crosshair overlays do not wipe the frame. The post render turns clearing back on for its
  own quad and must turn it off again, or the overlay render erases the processed picture.

A render target holds linear light, while the book's techniques are written against the
picture as seen: posterisation bands in display space and gamma is display gamma. The chain
therefore converts to display space on the way in (`pow(c, 1/2.2)`) and back on the way out,
where the renderer applies its own output transform for the canvas.

Cel shading is the one pass whose first version was unusable: quantising each pixel's own
luminance turned a detailed sky into coloured blobs and flattened a dim corridor to black.
It now bands the luminance of a *blurred* copy and applies that as a clamped gain, so the
shading goes flat while the artwork inside each band keeps its detail. Cel ink, rim and
foam measure a **relative** depth jump (`|d - d'| / d`) rather than an absolute one in world
units: adjacent pixels on a grazing floor differ by metres — an absolute threshold inks the
whole frame — while a silhouette differs by a large fraction of its distance.

Depth-dependent passes have no position or normal buffer to read — a forward renderer does
not have one — so they rebuild both from the depth buffer: `perspectiveDepthToViewZ` turns
the stored depth into a view distance, and the projection scale (tan(fov/2)·aspect,
tan(fov/2)) turns a screen position back into a view-space point. Outlining, cel ink, rim,
foam, SSAO, SSR, DOF and fog all share that reconstruction.

Runtime control is the Shader Engine's event group: `setPostFxStack`, `setPostFxPass` and
`setPostFxParam` write into `state.postFx` (a stack switch, a per-kind disable map and a
value map), and `postFxPassEnabled` / `postFxParamCompare` read them. Values a script sets
start from the project's stack and reset with the level; the project's own parameters are
never overwritten. The renderer writes one uniform per parameter every frame and rebuilds
the graph only when the *shape* changes (a pass added, enabled or reordered, or a different
lookup-table grade) — a slider never recompiles a shader.

A bughunt over the engine found five defects worth remembering, because each one is a class
rather than a typo:

- **A checked pass in a disabled stack did nothing.** The card's On switch wrote
  `pass.enabled` and left `postFx.enabled` false, so the panel showed a running effect that
  the renderer skipped. `setPassEnabled` now switches the stack on whenever a pass is
  switched on, and the panel uses it (as does "add a technique").
- **The arrow buttons could not fail gracefully.** ↑ on the first card and ↓ on the last one
  threw an error into the status bar; `canMovePass` decides the button's `disabled` state and
  `movePass` answers with the same stack when a move is impossible.
- **Motion blur darkened the whole picture.** The frame kept for the trail was copied from
  the render target in linear light while the chain works in display space, so every frame
  was `mix(display, linear, amount)` — a static scene came out visibly darker. The copy now
  goes through the same display conversion, and it covers the whole drawing buffer (the copy
  used to render inside the game viewport, leaving stale pixels around it).
- **Every slider step recompiled the shader.** `postFxSignature` included the parameter
  values, so dragging a slider rebuilt and re-linked the chain on each change. The signature
  is now the stack's *shape* — order and which passes are on — and values are uniforms. The
  lookup-table grade stays a rebuild because it bakes a texture.
- **A brand-new motion-blur target was blended in before anything had been drawn into it.**
  The trail now has a `historyReady` uniform that is zero until a frame has been copied, and
  is reset whenever the blur leaves the stack or the target is resized.

The lookup table carries five grades — neutral, warm, cool, sepia and **drained**. The
drained one exists for the Silent Hill preset: sepia keeps a warmth that a fog-bound town
should not have, so the drained grade pulls almost all the colour out, cools what is left
and lifts the darks out of black.

The **Shaders** tab (`public/shader-engine-panel.js`) is the editor for all of it: presets,
a card per technique with its chapter, toggles, ordering and one slider per parameter, and a
list of the techniques not yet in the stack.

- **The arrows, the On toggles and every slider were dead.** `change` returned a listener
  wrapper and every call site that handed it to `addEventListener` worked, while the ones
  that called it and dropped the return value — `reorder`, the toggle and slider callbacks —
  edited nothing at all. Clicking an arrow was silently a no-op. `change` now performs the
  edit, the listener sites wrap it, and `test/shader-panel.test.js` clicks the controls
  against a small fake DOM so a dead control fails a test instead of a playtest.
- **Passes sample the frame as it entered the chain.** A pass that reads neighbouring
  fragments (blur, bloom, sharpen, cel, dilation, depth of field, SSR, refraction, flow,
  pixelization, chromatic aberration) sees the *source*, not the pass above it, so a colour
  pass placed above one is partly undone. The catalogue carries a `reads` marker per
  technique, `postFxOrderWarnings` reports the stacks that break the rule, and the panel
  prints the warning above the stack. Silent Hill is ordered around it: focus, aberration
  and glow first, grade and fog last. `Docs/shader-engine.md` is the player-facing
version, including which of the book's chapters are architecture rather than passes
(deferred rendering, render-to-texture, reference frames).

### Renderer selection and GLSL effects


OpenDLE now prefers **WebGPU** when the browser can initialize a usable adapter
and device, and falls back to **WebGL2** otherwise. The preview reports the
actual initialized API and the reason for fallback; a device/backend failure
is not silently reported as WebGPU success. Browsers do not expose Vulkan
directly: a WebGPU implementation may use Vulkan internally, but OpenDLE cannot
select or promise that native driver API.

When a 3D editor view is open, a WebGPU playtest borrows its renderer and device,
using a separate canvas target. Matching model scenes, artwork and identical static
surface buffers are shared; model texture pixels can still be released after upload.
The renderer and shared resources remain alive until their last view closes. Editor
updates are deferred while Play owns the renderer, and pending model decodes finish
before Play borrows it. Different levels or changed surfaces may need new resources.
Runtime state, physics, per-view render targets and dynamic effects remain separate;
this is not full asset streaming or a fixed RAM limit. WebGL2 uses separate renderers
because its contexts cannot be moved between canvases.

Environment contains a GLSL effect editor and the active **World shader**
selector. Effects are portable project data:

```json
{
  "id": "dim",
  "name": "World dimmer",
  "language": "glsl",
  "uniforms": { "strength": 0.8 },
  "source": "vec4 effect(vec4 color, vec2 uv, float time) { return vec4(color.rgb * strength, color.a); }"
}
```

Store these in `project.shaders` and select one with
`environment.shaderId`. Numeric uniforms are declared by the engine; do not
duplicate their declarations in source. This is a portable GLSL **effect
subset**, not an unrestricted GLSL vertex/fragment program or arbitrary
GZDoom shader importer. The shader is compiled through Three's node pipeline
for the selected backend, not interpreted as JavaScript. Unsupported constructs
produce explicit errors.

The current GLSL subset supports float/vec2/vec3/vec4, initialized locals and
`const`, whole-local reassignment/compound arithmetic, swizzles and a final
vec4 return. Intrinsics include abs/sign/floor/ceil/fract, trigonometry,
exp/log/exp2/log2/sqrt/inversesqrt, mod/min/max/pow/step/clamp/mix/smoothstep,
length/distance/dot/normalize. Loops, branches, texture sampling, helper
functions and assignment to inputs/uniforms are not supported yet. Source is
parsed/type-checked during project validation as well as renderer setup.

Visual scripts can use `shaderEnabled`, `setShaderEnabled(enabled:yes|no)`
and `setShaderUniform(uniform,value)` with expression-driven values, for
example `=sin(time) * 0.25 + 0.5`. Runtime overrides reset on Play and never
overwrite the shader's initial values. Effects and commands use the same
validation through editor, save/export and MCP `shaders_set`.

**Compatibility boundary:** this is the first scripting/mechanics layer
toward the requested Doom II/GZDoom target, not an accurate replica yet.
Movement still uses Rapier and render-frame timing, not Doom's 35-tic
momentum/friction/step semantics. Hitscan uses a deterministic prototype RNG,
not Doom's random table, autoaim, refire spread or weapon-state machine.
Not implemented: complete weapon state machines, the computer map,
full monster states/pathfinding/special attacks, music, gibs,
full Doom-specific pickup behavior, difficulty rules, generalized locked switches,
crushers and remaining linedef/sector specials, complete hazards/secrets/exits,
scripted GZDoom intermissions and original GZDoom save-file compatibility. These need
additional native primitives plus editable default rules and compatibility
tests; installing the starter does not make an imported WAD play like Doom.

Existing saved Engine sheets are never silently replaced. Restart the service
and reimport a game to receive updated default mechanics; save/export authored
changes first. You can then edit the installed rules without an importer
overwriting them.
Legacy WAD projects missing the HUD, audio or current combat starter show an
explicit reimport warning. The 3D layout is an editor with a fly camera, not a
running game: use **Play world** for HUD, sound and gameplay.

### Doors, lifts and moving sectors

ZDoom/UDMF linedef specials run through `shared/line-specials.js`, which follows
GZDoom's own units: a special's speed argument is `SPEED(a) = a/8` map units per
tic, and its delay is either `TICS(a)` (ticks) or `OCTICS(a)` (eighths of a
second), depending on the special. Reading the raw number as units per tic made
every door and lift eight times too fast; a real door in `Furdm05` (speed 82,
delay 34) opened in two frames and shut again in the same moment, because the
delay had been read from the argument before it. `Generic_Door` (202) and
`Generic_Lift` (203) also take their `kind`/`delay`/`target`/`height` from the
arguments GZDoom documents, and an unknown door kind does nothing. Classic Doom
lines, which carry no ZDoom arguments, use Doom's own constants instead:
`VDOORSPEED` 2 units per tic, `VFLOORSPEED` 4, `VDOORWAIT` 150 tics. ACS `LSPEC`
calls always use the Hexen table and its units, and a used or crossed Hexen line
passes itself to the special, so a tag-0 door opens the sector behind it.

Every special reads its arguments in GZDoom's order (`lnspec.cpp`), with targets
from `floor.cpp`/`ceil.cpp`: `Plat_DownByValue`/`UpByValue` take the delay in tics
before height × 8; `Floor_LowerInstant`/`RaiseInstant` move by height × 8;
`Floor_RaiseToLowestCeiling`, `Floor_LowerToLowestCeiling`, `Floor_RaiseToCeiling` and
`Ceiling_LowerToFloor` target ceilings and floors (with their gap argument), not
neighbouring floors; `Floor_RaiseAndCrush` stops 8 below its ceiling;
`Ceiling_CrushRaiseAndStay` crushes down to 8 above the floor and returns;
`Ceiling_MoveToValue` honours its negative flag; `FloorAndCeiling_LowerRaise` opens
both planes outward at their own speeds; `Door_CloseWaitOpen` waits in octics;
`Door_LockedRaise` reads its lock from the fourth argument; and the `ACS_*` entry points
name the script in the first argument. `Teleport`/`Teleport_NoFog` send the activator to
the destination with the given TID (inside the optional tagged sector), and `Thing_Move`
moves a TID onto a map spot; teleported things land on the floor, except at a
`TeleportDest2`, which keeps the height it was placed at. `Teleport_NoFog`'s `useangle` 0
keeps the thing's own facing and momentum (a silent teleporter), and `keepheight` keeps
its height above the floor. Lowered ZDoom platforms (`Plat_DownWaitUpStay`,
`Plat_PerpetualRaise`) stop 8 units above the lowest floor around them and
`Plat_DownWaitUpStayLip` uses its own lip; `Plat_PerpetualRaise` cycles until
`Plat_Stop`. `Floor_RaiseToLowest` moves at GZDoom's fixed speed 2 (its second argument is
`change`). `Light_MinNeighbor` counts the sector's own level, so it never brightens.
`Thing_Damage` hurts the things with its TID or, for TID 0, the activator, and a negative
amount heals. `Thing_Projectile` and ACS `SpawnProjectile` fire from every thing with the
TID (the activator for 0), from that thing's height, with a byte angle and both speeds in
eighths of a unit per tic. ACS's stack forms of `Spawn`, `SpawnSpot`, `SpawnSpotFacing`,
`SpawnProjectile` and `Thing_Projectile2` read their arguments in source order, and
`Spawn`/`SpawnSpot` take fixed-point positions and byte angles like their direct forms.
`Line_SetTextureOffset` reads 16.16 fixed-point offsets, the side, the part flags,
the add flag and `NO_CHANGE`.

Collision has to follow those moving sectors, and a Rapier trimesh cannot be
edited in place. `shared/physics.js` keeps a static collider for the level and a
dynamic one for sectors that have left their spawn heights. The movable set is
discovered from the *sectors themselves*, not from event `moveSector` actions, so
doors opened by line specials, ACS or events all work: the first time a sector
moves, the static mesh is rebuilt without it (about 10 ms on a 241-sector map)
and from then on only that sector's geometry is re-triangulated (about 0.2 ms per
frame). Before this, only sectors named by an editable `moveSector` action were
ever updated, so an imported door opened, animated and stayed solid: the visual
world moved through `state.worldRevision` while the collider did not.

Using a door follows Doom's `P_UseLines` rather than a thin ray. `useWall` still
traces 64 units ahead for the nearest wall (hand-written rules attach to any wall),
but it also reports the nearest line that *carries a special*, picked from every line
within 64 units of the player, preferring the ones the player faces. A decoration or
blocking line in front of a door no longer swallows the press, and a door beside the
player no longer needs a perfect aim. Both ids reach the runtime as
`state.worldTriggers.use` and `state.worldTriggers.useSpecial`, and the `wallActivated`
"use" condition matches either, so imported door rules and authored ones keep working.

A switch line also changes the picture it shows. `shared/switches.js` flips the
*front* sidedef of the line the press reached — Doom's `P_ChangeSwitchTexture` —
before the door or lift behind it does anything, plays `switches/normbutn`
(`DSSWTCHN`) and, for a line Doom lets run again (the SR/WR/DR/GR forms), puts the
picture back after `BUTTONTIME` (35 tics) with `switches/exitbutn` (`DSSWTCHX`). A
once-only line keeps its on picture and ignores a second press, exactly as Doom
clears the line's special when it is used. Only a line whose type is pressed or
shot changes (`wallCanBePressed`/`wallCanBeShot` read the `W/S/D/G` and `1/R` prefix
of the canonical name), and a line with no special never does. A shot flips a
shootable line the same way, once per shot rather than once per pellet.

The pair is the `SW1…`/`SW2…` picture pair of Doom's own table. Doom's switch list
is compiled into the executable and the IWADs here carry no Boom `SWITCHES` lump,
so the import reads the `switch` declarations of the ANIMDEFS files a package ships
(zandronum.pk3 declares all 121 Doom switches) and any `SWITCHES` lump, stores the
pairs by picture *name* in `project.switches`, and imports the *second* picture of
every pair: a map only ever names the one it shows, so without this the on picture
was never part of the imported artwork and pressing a switch had nothing to show.
An older import animates only the pairs whose on picture it already had — reimport
the game to get the rest. The renderer draws walls from `state.walls` while a level
plays and rebuilds a wall's part when its sidedefs' pictures change, which is also
what finally made ACS `ReplaceTextures`/`SetLineTexture` visible in the preview.

`shared/sector-movers.js` derives doors and elevators from format-aware native
linedefs and `moveSector` events without changing the saved map. Classic recognition
shares the translator's semantic tables; inspectors and command target pickers use
the same derived descriptors. Floor barriers are moving floors, not ceiling doors.
An individual sector can optionally override its detected behavior in Properties.
Its `door` record stores `initial: "native" | "open" | "closed"` and
`activation: "native" | "proximity" | "manual" | "event-only"` (with optional `radius`,
`openHeight`, `closedHeight` and `speed`). The inspector exposes initial state,
activation, radius, heights and speed; the same settings are available through
MCP `sector_update`. Proximity doors open within their radius
and close when the player leaves; manual doors toggle with **E**; event-only doors
respond only to event-sheet actions. The `Door: open`, `Door: close` and `Door: toggle`
actions, plus the open/closed/moving conditions, target that sector directly.
Custom activation modes take ownership of their ceiling plane, so imported linedef/ACS
translations and `wallActivated` rules cannot bypass their activation setting.
Deliberate non-wall event rules can still move an event-only door with `moveSector`;
Native activation retains imported locks, waits and return cycles; explicit height
overrides remap endpoints without changing the trigger. Removing the override
restores native behavior. Detected doors accept Door actions without a `door` record.

The analogous `elevator` override stores initial `native | lower | upper`, the same
activation modes, optional `lowerHeight`, `upperHeight`, `speed`, `radius` and
`moveCeiling`. Elevator commands and conditions target detected or configured
moving floors. True ZDoom elevators (245-247) move both planes atomically through
one floor motion with `moveCeiling: true`, preserving headroom and rider transport.
Ordinary lifts and floor barriers retain floor-only motion. Runtime-only
`moverOrigins` retain native endpoint identity across changed initial states and
save/load; no derived descriptors or endpoints are written into the project.

The player capsule is one unit shorter than the 56 unit player height. Doom only
refuses a gap *smaller* than the player (`P_CheckPosition` compares with `<`), so a
niche whose ceiling sits exactly 56 above the floor is walkable there. In the browser
it was not: the full-height capsule plus the character controller's query offset could
not enter, which made the MAP01 exit door unreachable — the EXIT sign stands in a
56 unit niche in front of it, and pressing use opened a door the player could not walk
through.

### Physics and Blockbench models

1. In **Assets & sectors**, click **Import models**. The picker accepts a
   Blockbench **`.bbmodel`** project directly, a **GLB** (recommended) or a
   **`.gltf` 2.0** export plus its `.bin` and texture files. Files and whole
   folders can also be dropped anywhere on the Assets panel: a drop containing a
   model source is treated as a model import, so its buffers and textures travel
   with it. **Model folder** reads an export directory recursively. Resources are
   embedded for portable offline projects; remote URLs and parent-directory
   paths are rejected.
2. `.bbmodel` files are converted to an embedded GLB at import time
   (`shared/bbmodel.js`), so the renderer keeps a single glTF path. Blockbench
   cubes, `inflate`/`stretch`, per-face atlas UVs (including face rotation and box
   UV layouts), groups and pivots, element rotation, `rescale`, embedded textures
   and animation clips are kept. Atlas rectangles are used exactly as authored:
   Blockbench and glTF both measure V downwards from the top-left pixel, so a face
   samples the tile it covers instead of its mirror image (`1 - v` was applied for
   Blockbench's flipped-Y preview and landed every face on a neighbouring tile).
   Textures sample with nearest filtering and no mipmaps, because mipmapped
   sampling mixes the transparent atlas padding into the image and punches holes
   in alpha-tested faces. Animations are baked at the animation's snapping
   rate into glTF clips, so Molang expressions such as
   `math.sin(query.anim_time * 120) * 18` (degrees) and Bezier/Catmull-Rom
   keyframes play in the engine; a script this converter cannot evaluate is
   reported and baked as its first constant. Blockbench units are divided by 16
   (16 units = one block/metre), matching Blockbench's own glTF export default;
   RGBA textures import with alpha cutout so pixel-art transparency stays crisp.
3. Select a non-player object, assign its **3D model** in Properties and adjust
   **Model scale**. glTF uses +Y up; one glTF unit defaults to 32 map units.
   Imported model origins are retained for rendering and rotation, so put the
   origin at the feet in Blockbench when that is the intended pivot. A model
   replaces that object's billboard sprite; its selection box and 3D move gizmo
   follow the model's own bounds instead of the sprite or a distant model root.
   **Model pitch** and **Model roll** tilt the model without changing where the
   object faces: 180 pitch stands it on its head, 90 roll lays it on its side, and
   the box, the 3D view and the renderer all use the composed orientation
   (`modelOrientation` in `shared/entity-visuals.js`). In the 3D view the
   **Rotate object** rings turn the object about the axis of the ring you grab:
   the green ground ring is yaw, the red ring pitches, the blue one rolls.
   Models are parsed with the preview, so the first assignment reloads the 3D
   scene once; later edits apply in place, and swapping one model for another
   replaces just that object.
4. Choose an initial animation, playback speed, loop and auto-play, or attach
   **Model: play animation / stop animation** actions. Non-looping clips hold
   their final pose and raise **Model: animation finished** on the next event
   tick. Play restarts a clip; stop resets to its authored pose. Disable
   “Once” for reusable key/contact rules; do not put a restarting play action
   on an unconditional every-tick rule.
5. In Properties, enable **Rapier physics** and choose a body/collider. Model
   geometry is visual: collision uses the separately configured primitive.
   Collider dimensions are map units, centered above the entity's floor-relative
   elevation. A ball's total height is twice its radius. Kinematic/fixed objects
   move via explicit position actions; only dynamic bodies accept forces,
   impulses and velocity. Model rotation follows the full physics quaternion.
6. Attach **contact / trigger entered**, **exited** or **touching / overlapping**
   conditions, selecting two physics objects or an object and **Sector geometry**.
   `$self` addresses the owner; `$world` addresses static sector collision.
   Sensors report the same conditions but never block the capsule.

Physics runs at 60 Hz, with 64 map units per metre and gravity 9.81 m/s².
Force/impulse/velocity actions use SI units (N, kg·m/s, m/s); X/Y are horizontal
and Z points up. A force applies for one fixed tick; repeat the action for a
continuous force. Position action Z is an **absolute world height**, while
Properties elevation is relative to the containing sector floor. Omitting Z
on teleport places the object on its destination floor plus authored elevation.
Authored absolute Z is honored when play starts, including objects above carved tunnels.
The editor's handles, facing markers and volume centres use the same height as the artwork;
vertical moves update absolute anchors, and floor drops or elevation edits replace them.
A rigid body set to **none** creates no custom collider (solid Doom actors retain their native
actor collision). Teleports position a wedge or model at its base, not half a collider above it.
Physics synchronization preserves heights written by route followers, cue moves and thing
gravity. Cue offsets include an object's authored floor height and elevation, not only explicit Z.
The player capsule is radius 12, total height 56, with up to 24-unit autosteps.
A step is decided by the map, not only by what the capsule can shape-cast over: when a walking
player's move is refused, `stepUpOnto` in [`shared/physics.js`](./shared/physics.js) walks the
lines that move crosses within the capsule's reach, nearest first, and takes the first one whose
far side is a floor no more than one step higher with room under its ceiling and no one-sided wall
in between — Doom's `P_TryMove`, and the reason a landing narrower than the capsule no longer
stops the player dead (MAP01's staircase has three such landings under a lower corridor ceiling).
World colliders use sector floors, non-sky ceilings, solid walls and portal
height differences; explicitly omitted `wallsOnly` surfaces remain omitted.
Maps without sectors retain a bounded flat legacy ground plane.

Limits: 256 object bodies; model files and decoded model buffers have no fixed byte-size cap;
10,000 nodes, 2,000 meshes, 512 skins, 256 clips and 256 images per model.
Model source bytes are not charged to the embedded image budget. Model textures are drawn at up to
4096x4096, and the preview checks a 64-million-pixel budget across loaded model textures.
Large assets remain subject to project transport limits, available memory and renderer capabilities.
Draco, Meshopt and KTX2/Basis compression require decoders and are rejected.
Unknown required extensions fail explicitly; optional unknown extensions warn.
For `.bbmodel`, Blockbench free-form mesh elements, armatures (they import as
empties), locators, particle/sound/timeline keyframes and Blockbench plugins are
reported and skipped rather than silently dropped; each cube becomes its own mesh,
so very large cube-heavy models cost one draw call per cube.
Imported models are shaded as physical surfaces, not with Doom's flat light
levels. `MODEL_LIGHTING` in `public/render.js` holds the whole model light rig: a
dim studio environment used only for reflections and a little fill, a hemisphere
light that lifts shadows predictably, a key light that separates faces, a cool
rim light, and the floor a dark sector may dim a model to. It is tuned so a lit
face renders near the texture's own tone instead of washing out to mid grey (the
old full-strength environment plus a 2.0 hemisphere light rendered models ~2.5x
brighter than their textures). The classic world shaders keep their own
palette-faithful sector light, so tuning this rig never changes how imported
wall, flat and sprite art looks. There is no mesh-derived collision,
ragdoll, physics joints, animation blending UI or model/rig authoring editor yet.

### Interaction areas and reusable scenes

An **interaction area** is an optional volume around any object that engine
events can test, so "player walked into this room" needs no geometry work and no
hidden trigger object. Properties → **Interaction area** picks the shape and
size: **Box** (width/depth/height), **Sphere** (radius) and **Capsule** (radius /
height). The volume is centered horizontally on the object and spans the
object's floor plus elevation plus half its height, matching how Rapier bodies
are created, so the overlay and the physics shape agree. `DEFAULT_AREA` and
`AREA_SHAPES` in `shared/areas.js` define the defaults; a new area defaults to a
96×96×96 box.

Two engine conditions test it: **Player: inside this object interaction area**
asks whether the player is inside right now, and **Player: entered this object
interaction area** fires once on the tick the player crosses in, so an
unconditional rule opens a door or starts music exactly once.
Containment expands the area horizontally by the player's radius and compares
vertical spans against the player's 56-unit height, which is why standing on the
floor of a room counts as inside even though the capsule's center is above it.
`areaEntries` in the runtime tracks who is already inside; it is session state,
so it is excluded from save files. Using either condition on an object without
an area raises a clear error instead of silently never firing.

**Scenes** generalize "one object" into a group. Select an object, a wall or a
room, then **Capture scene** in the Assets panel's Scenes folder: the objects and
the events that own them are copied into `project.scenes` as a reusable
definition, centered on the selection's centroid so placing it lands where it was
captured. **Place at view** (or dragging the scene tile into the 3D view) copies
that definition into the map at the drop point, rotated to face the view. A scene
instance is a copy with fresh ids — there is no live link back to the definition;
re-placing is how you propagate a source change. Placement and direct layout `.node`
imports retain an editor-only `map.entityGroups` record with `kind: "scene"` and a
`rootId`. Picking any member resolves to that stable root and selects every member;
the layout lists and outline present one assembly. Move/rotate/scale (including
numeric inspector edits and floor drops), copy, duplicate, export and delete operate
on the whole instance. Local scripts and internal joints remap on copies. Runtime
objects remain separate so terminal-local state, physics and script targets retain
their normal semantics. Transform-only edits reuse media geometry; component
changes replace it instead of appending duplicate meshes on each drag frame.
Individual nodes are edited in the source scene, or after
the explicit **Ungroup into editable layout objects** action. Hierarchy-bearing
legacy node imports and recognizable `instance_<stamp>_<node>` placements are upgraded
once per map (`sceneInstancesVersion: 1`); arbitrary loose objects are not inferred.
Objects and events inside a scene cannot include the player. Captured events
keep their actions but drop their HUD `sheetId`, because a scene can be placed
in any level. Limits are 64 scenes, 128 objects and 256 events per scene.

### Exporting one object

Any object can leave the project on its own as a **`.node` file**: a layout object (right-click it in
the 2D map, the project tree or the object list → *Export as a file…*), a node or a group in a scene
(*Save .node*, or its context menu), or a whole scene object (the Scene objects list → *Export as a
file…*). One format covers all of them because they are the same thing from the data's side — an
entity with artwork, a body, an area, variables and possibly a script — and only the table it lives
in differs, which is what `layoutContainer` in [`shared/node-file.js`](./shared/node-file.js) bridges.

**The file stands on its own.** The artwork, the model, the shader and the sprite clips it paints
with are embedded — a clip brings its frames, and a file only carries a clip when every frame's
picture travels with it — so it opens on another machine with no project behind it. Three references
cannot travel and are dropped with a warning rather than written into a file that would dangle: a
**route** (`entity.path`) and a **layout group** (`entity.groupId`) both belong to the layout, not to
the object, and a **parent node** outside the subtree (saving a child saves that child, not its
group).

**The visual script is the author's choice.** Every export asks — "Include its visual script (N
events)" — with the count in front of them, and the answer is recorded in the file as
`script: { available, included }` so a reader can tell a script that was left out from one that was
lost. The script travels with the **sheet and the group** it was written in, so it reads the same way
where it lands; on import a sheet or group of the same name is rejoined rather than duplicated. A
rule that cannot travel is left out and reported, because half a rule set that arrives without its
partners is worse than none:

| a rule is left out when it names | why |
| --- | --- |
| an object outside the exported one | the object is not in the file |
| a route, timesheet, linedef, sector, zone, HUD element or animation | those belong to the project, not the object |
| a sprite clip or picture the file cannot carry | its frames or bytes are missing from the project |
| a parent rule that was itself left out | a sub-event without its parent is not a rule |

The same dialog is `askObjectExport` in [`public/export-object.js`](./public/export-object.js), and it
is the only path to `downloadNodeFile` — one place that revokes the blob **after** the click, because
revoking it in the same task cancels the download while the editor still reports success.

Importing works both ways: a scene takes a `.node` file with *Import .node*, and the layout takes one
with right-click → *Import an object file…*, which places it at the view centre. Artwork the project
already has identically is reused, a clashing id gets a fresh one, sprite clips and event sheets come
along when they are not already there, and the layout's own limits (`LIMITS.entities`) are what the
import is checked against rather than a scene's 128. The importer pushes into the project's own
arrays, so a layout import needs no copying back afterwards.
It prepares node, joint and event copies before mutating those arrays. Capacity errors therefore
leave the destination unchanged. Missing addon conditions remove the whole guarded branch; missing
actions are filtered individually, retaining gate-only parents when their sub-events survive.

### The Scene Object editor

For an author-facing walkthrough, see [Node editor, terminals and doors](Docs/node-editor.md).
It covers the saved example, exact inspector controls, node-file downloads and
the layout-specific terminal-to-door connection.

A scene is not only a bag of objects to place: **Menu → Layouts → Scene Object**
lists every scene in the project, and pressing one opens it in its own editor
laid out like Godot's scene dock (`public/scene-object-editor.js`). New scenes come
from **+ Scene Object**, which creates an empty one and opens it. Scene tabs across
the top keep several open, exactly like Godot's scene tabs.

| dock | what it does |
| --- | --- |
| Scene (left) | the node toolbar (add child node, duplicate, move up/down, expand/collapse, rename, delete), the node filter, then the node tree — Godot's top-to-bottom order, not the toolbar under the list. Right-clicking a node opens the same actions. |
| View (middle) | **2D** is a top-down blueprint with authored footprints, grid, bounds and hierarchy links. **3D** draws actual models, sprites, primitive meshes and media surfaces; nonvisual nodes use distinctive editor wireframes instead of anonymous cubes. Both views offer Select, Move, Rotate, Scale and Shape. The 3D viewport has pickable axis arrows, rotation rings, scale handles and six face-resize arrows. |
| Inspector (right) | accessible, labeled properties in folded categories — Transform, Node, Visual, Mesh, Sprite plane, Sound, Projector, Terminal, Panel, Model, Physics, Joints, Light, Interaction area and Script — plus a property filter and an expand/collapse menu. Empty categories are not drawn. |

**Add node opens a searchable creation catalog**, not an anonymous decoration. Presets include
Node3D groups, markers, oriented Sprite3D planes, billboard sprites, six primitive mesh shapes,
positional sound, image/video display projectors, interactive screens and code locks, point lights,
interaction areas, fixed/dynamic physics bodies, enemies, pickups, ramps and panels.
These are component presets over OpenDLE's existing entity types, not imported Godot classes.
The editor follows Godot-inspired workflows; it does not claim complete Godot API or node parity.

**Complex assemblies:** native copies retain sheet/group membership and execution phases.
Whole-scene nesting carries scene-level rules too; capture, subtree duplication, layout clipboard
and portable exports also carry unowned connections whose explicit object targets all belong to
the selection. Global for-each rules are not inferred as belonging to a selected subtree.
`sceneEventsForEntities` shares this selection policy, while `remapReferences` rewrites explicit
entity-reference fields and expression targets without modifying literal values or variable names.
Copied node/event identifiers are reserved for the whole batch and fit the project's 80-character
limit; event and entity mappings remain separate even when source identifiers coincide.

Joint coordinates use the same scene/map space as object positions. `jointWithin` includes
world-pinned constraints but excludes links to objects left outside the branch. Capture rebases
anchors once; placement/import rotates anchors and axes; nesting/duplication translates them.
The capture's recorded `origin` is provenance, not another offset to subtract during nesting.
Node and layout transforms carry world pivots too. Joint capacity is checked before mutation,
never by silently omitting constraints from an otherwise successful copy.

**Transform controls:** Q selects, W moves, E rotates, R scales and T shapes. While holding the
right mouse button in Fly mode, WASD/QE instead move the camera. Move and scale axes are world
axes; 3D Shape arrows follow the full visual orientation, while 2D Shape follows yaw.
Position/elevation/rotation edits also carry descendants. Tilt controls are available for
oriented geometry, models and spatial groups; Doom billboards, panels and interaction areas
remain yaw-only. Scale carries child positions along world axes and multiplies authored
width/depth/height; it does not apply affine shear to differently oriented children.
Models and ordinary billboard sprites use their uniform visual scale.
Sound and light scaling changes the actual attenuation/light radius.
Shape pins the opposite face; Shift resizes symmetrically. Snap uses 32-unit positions/faces;
Alt bypasses the position grid during a 3D Move drag in both editors. Rotation rings
snap within 3 degrees of absolute 45-degree marks, without quantizing other angles;
Ctrl bypasses detents (and scene-editor grid snapping). 2D handles operate on the floor plane;
use the vertical 3D handle or Elevation for height.

Drags preview a private scene snapshot, including the complete subtree, and commit one validated
undo step on release. Escape, pointer cancellation, lost focus, view switches or external project
updates discard the preview without modifying project data or history. Dragging the node body
preserves the pointer's initial offset instead of jumping its origin under the pointer.

The Sprite resource accepts all picture/texture kinds for enemies as well as decorations.
The searchable resource picker ignores element-level blur while moving focus between its
search and choices; only an actual window blur closes it.

**The tree is read the way Godot's is read.** Each row is a twisty, a pictogram for the node's
type, and the name: [public/node-icons.js](./public/node-icons.js) draws them as line art in the
type's colour (a picture for a sprite, a sun for a light, a skull for an enemy, a gem for a
pickup, a wedge for a ramp, a dashed box for an interaction area), so the type is in the icon and
the row's tooltip rather than spelled out beside every row. A node carrying visual-script events
wears the small script mark the same way. The letters-in-a-box that used to stand there said
nothing about the node.

**Dropping a node lands where the line shows.** The middle of a row takes the node *into* that
node, and the top and bottom edges put it *beside* that node among its siblings with a line drawn
across the edge — Godot's split between reparenting and reordering. Both are one operation on the
data (`placeSceneObject` in [`shared/scenes.js`](./shared/scenes.js): a parent plus a place in the
order), so stored order and drawn order stay the same thing. Dragging onto the scene root still
ungroups.

A pointer-down in the tree selects **without rebuilding the rows**. They are re-rendered on every
edit, and replacing the row under a pressed button cancels the drag that press was starting, which
is why a node could only be dragged after it had been selected first. `select(id, { rebuildTree:
false })` moves the highlight in place and lets the rest of the editor follow.

**Every edge of the editor is draggable.** The tree and the inspector are columns with
their own separators (`#scene-splitter-dock`, `#scene-splitter-inspector`), the same
ones the app shell uses: drag an edge, double-click it to reset that side, or focus it
and nudge it with the arrow keys (`Shift` for bigger steps). The widths live in
`--scene-dock-width` / `--scene-inspector-width` and are remembered next to the app's
own panel sizes (`public/splitters.js`), and the scene view is what gives way last: when
a narrow window cannot fit both columns, the inspector sheds first, then the tree, and
only then do both scale down — `clampLayout` measures the editor itself, so the
viewport keeps its width instead of being pushed off the panel.

The scene itself is the tree root, so its inspector edits the scene name and its
origin. A scene's nodes can be grouped: `parentId` on a scene object turns the
list into a tree, and moving a parent in the view or in the inspector carries its
whole group. Grouping is an **editing aid**: coordinates stay absolute inside the
scene, and `instantiateScene` drops `parentId` when the scene is placed in a map,
so a placed copy is a flat set of map objects and older scenes keep working.
Cycles and dangling parents are rejected by `validateProject`, and every edit goes
through the normal project edit path, so undo, validation and the browser draft
all apply as they do elsewhere in the studio.

**The 3D tab is a real renderer** (`public/scene-3d-view.js`), not a picture of one:
imported models are their actual meshes with their own materials under studio
lighting, sprite nodes are camera-facing billboards sized by the artwork and
`spriteScale`, light nodes add a real `PointLight`, and the floor is a 64-unit grid.
Picking raycasts what is drawn, so clicking a model selects the node you can see, and
dropping an asset meets the same floor the camera sees. The viewport keeps its own
GPU context and only starts on the first visit to the 3D tab; the models it parses
are cached per asset, and the editor keeps its camera model (`state.fly` /
`state.orbit*`) and merely aims the real camera, so the fly and orbit modes, the WASD
movement and the menus all work exactly as they did.

The 2D tab keeps a plain 2D canvas: the blueprint is cheap, needs no GPU context and
stays readable at any zoom. Colours and node icons come from the stylesheet (the
app's CSP refuses inline style *attributes*, so tree indentation and the dock popup
are classes; CSSOM writes such as a menu's `left`/`top` are allowed and are how the
menus and the drag ghost follow the pointer). The canvas reports what it drew on
`dataset` (`nodes`, `models`, `sprites`, `placeholders`, `failed`, `selection`), which
is how the fixture tests check the viewport from the outside.

**Two 3D cameras, fly first.** The 3D view opens on a **Fly** camera because that is
how the layout's 3D view moves: right-drag looks around, `W`/`A`/`S`/`D` walk, `Q`/`E`
drop and rise, `Shift` is four times faster, and the wheel sets the speed. It reuses the
layout view's numbers (320 u/s, a `.05 s` capped frame step, 16–8192 u/s from the
wheel), so both 3D views feel the same. The camera mode buttons are next to the 2D/3D
tabs and only appear in 3D; `Orbit` is the original camera that circles the scene root
(left-drag orbits, right-drag dollies, the wheel zooms), and the 3D view's context menu
lists both with the current one ticked. Switching modes keeps the viewpoint: going to
orbit derives the orbit angles from the fly camera's position, and going back to fly
places the fly camera where the orbit camera sat, looking at the origin. Keys are read
from the canvas, so typing in the node filter never moves the camera, and in orbit mode
they do nothing at all.

**Dropping onto a scene.** Assets, other scene objects and layout objects can be
dragged into the view or onto a tree row, using pointer events like the layout's own
drag and drop (a tile that contains an `<img>` would otherwise start the browser's
image drag and swallow the drop):

| dragged | dropped on a node | dropped on empty space |
| --- | --- | --- |
| sprite, flat, texture, weapon or sky asset | sets the node's sprite, and removes its model | places a new decoration that already carries it |
| 3D model | sets the node's model | places a new decoration holding the model at scale 32 |
| another scene object | nests its objects under that node | nests it at the drop point as one group node |
| a layout object | copies it in under that node | copies it in at the drop point |

A hint band over the viewport says what the drop will do before the button is
released, and the whole gesture is one undoable edit (`shared/scenes.js`:
`setSceneObjectAsset`, `addSceneObjectFromAsset`, `addSceneObjectFromEntity`,
`nestScene`). The scene editor's sprite and model rows open a **searchable asset
picker** (`public/asset-picker.js`) instead of a `<select>` of every asset: an
imported game has around 1500 sprites, and a list that long is unusable and slow to
build. The picker shows the first 200 matches, filters as you type, and keeps the
current value on top.

### Runtime media and interactive scene nodes

These are ordinary project entities decorated with media components, so they use the
same project save, scene placement and playable-build paths as other objects.
`public/world-media.js` supplies the shared geometry and terminal surface used by the
game renderer and 3D scene preview.

- **Sprite planes** display the entity's assigned image texture on a fixed-orientation,
  bottom-anchored quad; PNG transparency is retained. They are geometry surfaces, not
  camera-facing billboard sprites.
- **Positional sound** uses an embedded sound asset. Autoplay begins from the Play
  gesture, then the source is mixed by distance within its configured radius with
  linear attenuation. Looping uses a native Web Audio loop. Leaving range or pausing
  stops the source while preserving its playback offset; re-entering range or resuming
  restarts it. Missing assets, decode failures and playback errors are reported in the
  preview rather than silently ignored.
- **Projectors** display an assigned image or an embedded local MP4/WebM video on an
  oriented plane. Video imports are embedded (up to 64 MiB each), so a project and its
  exported playable build need no external media URL. A projector is a display surface:
  it is **not** a depth-projected decal, projector light or scene illumination.
  Autoplay, looping, muting and opacity are node settings; browser playback failures
  are surfaced to the preview.
- **Terminals** render their CanvasTexture interface directly on the oriented 3D
  surface, with no popup or HUD overlay. A centre-camera ray maps aim and clicks to
  texture UVs; the pointer is painted on the surface, replacing the gameplay crosshair
  in range. Pointer lock, look and movement remain active. `interactingWithScreen`
  exposes the transient targeting state to visual scripts; attack inputs and player
  weapon emission are blocked until aim leaves the screen. Walls occlude interaction,
  as do leaving play, node removal or leaving interaction range. New keypad/screen presets declare a local
  text variable `digits` and a named `submitted` signal. Each digit and Clear update
  `entity.variables[terminal.inputVariable]` (including leading zeros); Enter emits
  `terminal.submitSignal` with the entered text, even for an incorrect code.
  The code still controls the screen's own unlocked display. Terminal mode can offer
  up to 12 data-only buttons; once unlocked, a button emits its configured number,
  string or boolean value through that signal. Legacy terminals without the new
  fields still assign `1` or the button value to their configured global `variable`.
  Setting `variable:null` disables that legacy global output. These controls do not
  open web pages or execute scripts.

Local digits are ordinary runtime state: game-save slots preserve them, and a
recreated surface initializes its displayed input from that local variable.
The unlocked display/focus and pending signal emissions are transient and are not
replayed by a game save. Saving a project in the editor saves initial values, not a
play session. Local video payloads and
projector assignments do travel with project-folder saves and playable exports.

#### Named signals and terminal connections

The node inspector's **Script** section edits typed local variables and a
comma-separated list of signal declarations (`entity.signals`, up to 32 unique
names). Names start with a letter/underscore and contain up to 80 letters, digits
or underscores. The **Events** button edits that reusable scene's own rules,
not the layout instance. Layout objects expose the same declarations beside
their local variables. MCP uses `signals_set` and ordinary `events_add_rule`.

**Signals: On signal** (`onSignal`, fields `entityId,signal`) is the first
condition of a top-level AND rule. Choose the emitting object, or **This object**
in its own script. Add **Object: compare local variable** to check `digits`, or
**Signals: compare emitted value** (`signalValueCompare`, fields `operator,value`)
to filter the emission's immutable payload. Differently typed payloads do not
match. **Signals: emit signal** (`emitSignal`, fields `entityId,signal,value`)
sends a number, text or boolean. Ordinary sub-events beneath a signal listener
inherit its object context and emitted value.

This is a Godot-inspired named-signal/visual-connection workflow, not Godot's
synchronous scripting API. Delivery is FIFO and one-shot per emission and enabled
sheet phase. Listeners execute in their authored interface/before-physics/after-physics
phase; emissions to an already completed phase wait until its next tick. Multiple
subscribers receive each emission, and same-phase chains do not depend on rule
order. Gameplay delivery pauses with gameplay; interface listeners can still run
in menus. Queues and per-tick dispatch are bounded to 256 emissions and signal loops
raise an explicit error. Source references remap when duplicating, nesting, placing
or importing nodes; signal names and payload literals do not.

[Access terminal](public/examples/access-terminal.node) is a saved, portable keypad
with a chassis, local `digits`, `submitted`, default PIN **1234**, and no global
output. Drag the file into a layout or import it into a scene. Connect **On signal**
from its terminal instance plus **compare local digits = "1234"** to a door action
in the destination layout. Door-sector references deliberately stay in the layout:
a portable node cannot assume the receiving project has the same doors.

### Physics nodes: colliders and joints

Every node in a scene can carry a rigid body, and any two of them (or a node and the
world) can be joined by a Rapier joint. The inspector's **Physics** category edits the
body: type (fixed, dynamic, kinematic), collider shape (box, ball, capsule, **cylinder**,
**cone**), its size, mass, friction, restitution, sensor and rotation lock. The body the
node menu's *Add a physics body* creates is a dynamic box the size of the node, ready to
be tuned.

The **Joints** category is the new part. `Connect to` picks another node and builds a
joint between them: the node you are editing becomes the moving part, and the other
becomes the mount (it gets a fixed body if it had none), so a hinge or a slider swings
the thing you picked. Each joint shows its type — fixed weld, revolute hinge, prismatic
slider, spherical ball socket, rope or spring — with the axis and limits for the two
that take them, a motor target, and the length/stiffness/damping a rope or spring needs.
Joints draw as a dashed link through their anchor in both views: in the scene editor and
in the game.

A joint is data (`scene.joints`, `map.joints`) validated against the objects that exist
(`shared/joints.js`): both sides must be rigid bodies, an object cannot be joined to
itself, and a joint cannot outlive the object it held. Placing a scene re-points its
joints at the copied objects, duplicating a group copies the joints inside it, and
`removeEntity`/`removeSceneObjects` prune the joints that referenced what they removed.
`shared/physics.js` builds them with Rapier after the bodies exist — `fixed`, `revolute`,
`prismatic`, `spherical`, `rope`, `spring`, with limits and motors — and a joint with one
open side is pinned to a fixed body standing exactly at the anchor, which is how a
swinging door hangs from its frame.

### Per-object shaders

The project's shader list (`shared/shaders.js`, edited in **Environment**) applies to the
level through `environment.shaderId`. An object can now carry one of its own: the
inspector's **Shader** row in *Visual* lists the project's shaders, and the object's
choice wins over the level's. Both renderers honour it — `public/render.js` for the game
and the playtest, `public/scene-3d-view.js` for the editor's 3D tab — by wrapping that
object's materials (`MeshStandardMaterial` for models, the sprite billboard, the panel
slab) with the compiled TSL effect. Effects are compiled once per shader id and shared,
and a per-object effect can never leak into the shared sprite template material: an
object with a shader gets a material of its own. Validation only accepts a shader that
exists in the project (`validateEntityShaders`), for map objects and scene objects alike.

### Refraction and Shadertoy effects

A translucent panel used to be *see-through* and nothing more: the level showed through it
undistorted. Effects can now read what is actually drawn behind them. When any visible
object's shader samples the screen, the renderer first draws the sky and the world into a
render target with those objects hidden, then draws the frame with the target available as
`iChannel0` (`screenUv` is the fragment's own place on the viewport, so an effect can offset
where it reads from). That extra pass only happens while such an object is on screen —
`needsScreenPass()` decides per frame, and the editor viewport reports `dataset.screenGroups`
and `dataset.screenPass` so a test can see the decision.

Three things about that graph are load-bearing, and each of them silently produced a
*fragment stage that wrote nothing at all* (the symptom: `GL_INVALID_OPERATION: Active draw
buffers with missing fragment shader outputs`, and an invisible object):

* Three's WebGL node builder writes the fragment result into a local called `fragColor`, so
  a shader local may never keep that name. The compiler prefixes every local (`fx_<fn>_<name>`).
* A local declared inside the `if` that guards the statements after a `return` belongs to
  that block, so every later read of it reads an undeclared variable. Locals are declared in
  the function scope first and only assigned in order.
* `TSL.If(condition, () => local.assign(value))` returns the assignment node, which TSL turns
  into a `return` and then discards for an inline `Fn` — the assignment never happened. The
  guarded callbacks return nothing.

A panel with a shader is therefore drawn as its own `MeshBasicNodeMaterial` whose `colorNode`
*is* the effect, rather than by replacing a lit material's output: folding a screen sample
into a translucent physical material's output drew nothing in the WebGL 2 backend.

The built-in **Glass (Shadertoy)** effect is written the way real glass is described, and it
is the reference for what a screen-sampling effect should do:

| step | what it does |
| --- | --- |
| surface normal | value noise, two octaves, centred on zero — its slope is the normal, so the sheet undulates instead of leaning as a whole (a leaning sheet reads the picture from somewhere else entirely, which is what makes strips look painted) |
| refraction | `refract(-eye, normal, 1 / ior)` bends the eye ray, and the picture is read where the bent ray leaves the sheet; the distance travelled is in viewport units and is the whole strength of the effect |
| dispersion | six taps between the red index (1.31) and the blue one (1.72), weighted towards the middle, so the edge of whatever is behind splits into colours instead of showing three hard fringes |
| caustics | one further read along the same bend: where it crosses a contrast edge, the sheet focuses light and brightens |
| fresnel & glint | the sheet goes opaque at a glancing angle and a specular highlight sits on the steepest part of each ripple |

Two mistakes are worth remembering, because both produced a flat grey plate that looked like
a texture on a plane rather than glass: taking the fresnel dot product against `-eye` (which
saturates to "opaque everywhere"), and sizing the refraction offset in *world* units so the
bend was under a pixel and invisible. The panels themselves stay flat slabs — all of the look
comes from the effect.

Effects can be written in **Shadertoy's shape** as well as the engine's own:

| Shadertoy | here |
| --- | --- |
| `void mainImage(out vec4 fragColor, in vec2 fragCoord)` | rewritten into the `effect` entry point (`shadertoySource`) |
| `fragCoord` | the pixel on the viewport: `screenUv * iResolution.xy` |
| `iTime`, `iResolution`, `iMouse`, `iFrame` | live values; `iMouse` is zero and `iFrame` counts at 60 Hz |
| `iChannel0` | what the renderer drew behind the object; `iChannel1`–`3` sample black |
| `if`/`else`, bounded `for`, `break`/`continue`/`return`, helper functions, `mat2`–`mat4` | compiled to TSL `If`/`Loop`, one `Fn` per helper |
| `texture(iChannel0, uv)` | the same sample as `sampleScreen(uv)` |

A shader cannot escape the sandbox: preprocessor directives, `while`/`do` loops, arrays,
structs and any resource other than those channels are refused with a message, and the same
parse runs at save time so a broken effect is reported in the editor rather than on the GPU.
**Add a Shadertoy effect** in *Environment* starts one off, and a Shadertoy shader can simply
be pasted into the source box and applied.

### Panels and the plastic strip curtain

A panel is a flat translucent slab: `entity.panel` carries its size, colour, opacity,
roughness and metalness (`shared/panel.js`). It is drawn as a real box in both renderers, so
a panel is also something you can make a rigid body out of — and the 2D blueprint draws it as
a translucent strip. A panel *without* a shader is a `MeshPhysicalMaterial` with
transmission, thickness and attenuation, so it refracts what is behind it on its own; a panel
*with* a shader is a `MeshBasicNodeMaterial` whose colour is that effect (see above).

**Add a plastic strip curtain** (node menu, scene root menu, or the 3D view menu at the
pointer) builds exactly the thing in the reference photo: a row of thin translucent
strips down to the floor, each its own node with a dynamic box collider and a
**spherical joint at its top edge**, anchored to the world. The strips wear the project's
**Glass (Shadertoy)** effect — created by the action on first use — so they bend the light
that crosses them instead of merely being transparent. They hang, the player's
character controller pushes them aside as they walk through (the capsule applies impulses
to dynamic bodies), and they settle back. `curtainStrips()` lays the strips out along the
object's facing, so an angled curtain works too, and the inspector's *Panel* category
tunes the colour, opacity, size and thickness of any strip afterwards.

The strips stay flat slabs on purpose: the glass is the effect, not geometry, so a `.node`
file carries the whole look in its shader and nothing has to be modelled. Because the
spherical joint lets a strip turn about any axis, a strip can also *spin* about the vertical
one — the hinge has no preferred facing, so a curtain pushed hard fans out instead of
swinging back into line.

### Preview viewport and the scissor box

The playtest draws the world into `gameView(...)`: the whole drawing buffer, or a smaller
central rectangle for a reduced *Screen size* or a reserved status bar. Three never
re-applies a scissor rectangle that matches the drawing buffer — it compares the rect with
the screen and leaves the GL context alone — but `setScissorTest(true)` still enables the
test, with whatever box the context last held. That box is the renderer's construction size
(800x450), so on a preview of any other size the world was clipped to an 800x450 corner of
the canvas and the clear colour showed around it, looking like two black rectangles over the
level. `viewNeedsScissor()` therefore turns the test on only for a real sub-viewport; a
full-buffer view leaves it off (`test/game-view.test.js` guards the rule).

### Node files (.node)

A node can be saved on its own and imported into another scene: **Save as a .node file**
on the node menu writes a JSON document (`shared/node-file.js`), and *Import a .node
file…* (node menu, scene root menu, 3D view menu, or by dropping the file on the asset
browser) installs it at the pointer.

The file is self-contained, because a node that names artwork by id would otherwise
break the moment it left its project:

| part | why |
| --- | --- |
| `nodes` | the node and the group under it, in coordinates relative to the group's corner |
| `joints` | the joints inside the group, plus the ones that hang it from the world |
| `assets` | the sprite, flat and model payloads the nodes actually reference |
| `shaders` | the shaders an object in the group runs |
| `events` | only the events that talk to objects inside the group; others are listed in `warnings` |

Importing gives every node, joint and event a fresh id, remaps the grouping and event
references, can rotate the group and hang it under an existing node, and leaves the
artwork alone when the project already has the same asset. An asset id that exists with
*different* content is imported under a new id and the copied nodes are re-pointed at it
(`planNodeFileInstall`), so a file never silently picks up someone else's texture. The
whole import — artwork, shaders and nodes — is one undoable edit, and a damaged file is
refused with a reason before anything reaches the project (`validateNodeFile`).

### Addons: extensions for a project

Start with the [extension installation and authoring guide](Docs/extensions.md)
for a working three-file addon, local archive workflow, complete manifest/API
reference and troubleshooting. For generators of ordinary rules instead, see
[scriptlets](Docs/scriptlets.md).

**Menu → Addons** (top left, beside About) is where extensions are installed. An addon is a folder
with an `opendle-addon.json` in it, and it may add:

| what | how it arrives |
| --- | --- |
| event **actions and conditions** | declared in the manifest, drawn and validated by the same code as the engine's, offered in the event sheet's **Addon** category |
| **artwork, shaders, HUD elements and animations** | copied into the project when the addon is installed, tagged with its id |
| a **script** — a panel, a menu button, a frame hook, anything the page can do | `entry` in the manifest, loaded from `/api/addons/<id>/<file>` |

Install from a URL: a **GitHub repository** (`https://github.com/owner/repo`, optionally `#ref` or
`/tree/ref`), an **https zip or tar.gz**, or an **FTP (or explicit-TLS FTPS) archive**. The URL is
read by the server (`server/addons.js`), which downloads it bounded at 32 MiB, unpacks it with the
zip reader the project importer already uses or a small tar reader, refuses paths that leave the
archive, keeps **text files only**, and finds the shallowest manifest so a repository that collects
addons in `addons/<name>/` still works. The panel shows what arrived — name, author, what it brings,
which files were left out — before anything is installed, because **installing is trusting**: the
script runs in this page with the editor's own access.

The download is a hostile input, so it is bounded at every step rather than at the end of one:

- the **body** is read in a stream and refused the moment it passes the cap, and the clock covers the
  whole read, not only the headers (a server that answers and then drips bytes used to pin the request
  and grow the heap);
- **redirects are followed by hand** and the URL policy is re-applied at every hop, so an https URL
  cannot bounce to a plain-`http` address the policy exists to refuse;
- the **FTP data connection goes to the host that was typed**, not to the address a `PASV` reply names
  — RFC 959 lets the client ignore it, and trusting it let a server point the studio at any host and
  port;
- a **PAX header** carries the paths a plain tar name cannot (GitHub tarballs use them), so an addon
  file deeper than 100 bytes is no longer truncated or dropped;
- an archive holding **two addons side by side** is refused rather than silently installing the
  alphabetically first, and files outside the addon's folder are reported as left behind.

**The project is the store.** `installAddon` (`shared/addons.js`) puts the record — manifest,
files, source URL, digest — into `project.addons` and copies the declarative content in, so an
exported project carries its addons and needs no separate install.

`addons` is a **game-level key** (`shared/game-levels.js`), like `assets` and `actors`: an addon adds
a *vocabulary*, and one level cannot have a command the next one lacks. Switching levels therefore
keeps it, and a dormant level is validated with it — otherwise a rule written on the map that is
closed would read as "Unknown action" the moment it were reopened.

Removing an addon takes back exactly what it added and **strips its commands out of the rules that
used them** — in the open level, in every closed level's stored snapshot, in scenes and in timesheet
cues. A rule left with nothing is dropped **with its sub-events** (an orphaned child is a project
that fails "Sub-event parent must precede it"). Content is harder to take back than a command, because
an object can be drawing with the addon's artwork or a rule clicking its HUD element, so the removal is
applied and the project validated: one that this broke is **put back and the removal refused** with the
reason, and the level asset caches are pruned either way. A caller that catches that error must read the
project again rather than hold a reference into the contents that were restored.

Switching an addon off is softer — its commands stay valid in the project (and stay *checked*: a
switched-off addon still describes its fields, so re-enabling cannot reject a value that was written
while it was off), they simply do nothing, and the panel says how many rules that affects. A
requirement (`requires`) is switched on with its dependent; two addons may not both declare one
command, so the second install is refused, and switching one on under another that holds the type is
refused too.

Updating an addon is **one edit** (`replaceAddon`), not a removal followed by an install: the rules
that call it stay valid throughout, and a copy that cannot be installed leaves the previous one exactly
as it was.

**Where the "no limits" lives** is `public/addons-host.js`. Each enabled addon's entry is imported
and called with an `api`:

```js
export function activate(api) {
  api.actions.implement('my:sparkle', (context, action) => context.say('sparkle'));   // context: project, state, event, command, entity, find, player, say, sound
  api.conditions.implement('my:armed', (context, condition) => true);
  api.ui.tab({ id, label, render(container) });          // a tab beside the editor's own
  api.ui.menuButton({ label, run });                     // a button in the top-left menu
  api.ui.style('panel.css');                             // a stylesheet of the addon's own
  api.hooks.on('frame' | 'beforeStep' | 'afterStep' | 'levelStart', fn);
  api.edit(fn, label); api.status(text); api.dom;        // one validated edit, and the page itself
}
```

Implementations are kept **beside** the runtime, not in it (`setAddonHooks` in
`shared/runtime.js`): a save is data and a function cannot be one, so a game restored from a save
gets them re-attached when it is created. Unknown command types stay the no-ops they always were,
which is what lets a project open and play without the addon that wrote it.

An implementation is third-party code in the game loop, so it is **contained**: a throw or a rejected
promise is caught, reported to the addon's own log (the panel's card), and the action counts as done —
the rest of the rule, the rest of the frame and the preview all carry on. The context hands an addon:

- `state` — the live game state. Everything on it belongs to the engine except `state.addonState`, which
  is the addon's own bag and the one place its data should go. A save validates the state it is about to
  write, so a field an addon invents is refused at save time rather than producing a file the loader
  later rejects;
- `sound(name, volume)` — through the same capped, positional queue every other sound uses (an addon
  that pushed into `state.sounds` itself bypassed the cap and wrote a shape the audio player cannot
  place);
- `entity` — the object the command names (`$self` resolves to the rule's owner, `$player` to the
  player); `say()`, `find()`, `player`, `project`, `event`, `command`.

Field expressions are resolved against the addon's own field definitions, so a text expression in a
text field is legal and a number outside a field's declared bounds is rejected — the addon never
receives a value outside the contract its manifest published.

The host loads addons **per addon**: switching one off unloads that one and leaves the others' tabs,
hooks and module state alone, and `sync()` is serialised, because the panel fires it per click and two
overlapping runs used to leave addons loaded that the project no longer had. Each activation imports a
fresh module instance, and the URL carries a stamp of the addon's *content* (the fetched digest, or a
hash of its files for a hand-made addon) so editing a script reloads it.

Two constraints come from the studio's own content policy, and they are worth knowing before
writing an addon: a script has to be served from this origin (so it is served from the project, never
a `blob:`), and styles have to come from a stylesheet file rather than inline CSS.

**Two things an addon's commands touch besides the panel.** An object file (`.node`) exported from a
project whose script uses an addon arrives in a project that may not have it: the import strips the
command types the destination does not know (the engine's plus the ones its own addons declare — see
`knownCommandTypes` in `shared/engine-script.js`) and says which, instead of writing a project that
`validateProject` would refuse. And a **portable build serves its addons' files** from the project, the
same open GET the studio uses (a script has to be same-origin to run under the CSP, and `import()`
cannot send a bearer token), so an exported game runs the addons it was exported with.

`addons_list` over MCP answers with every installed addon and the commands it adds, so the assistant
can write rules against them with the same tool it writes engine rules with.

### Context menus everywhere

Every list, tile and view answers a right click through one shared menu
(`public/context-menu.js`), so the editor behaves the same way everywhere instead
of going silent outside the scene tree. The menu is plain data — `{ label, run,
disabled, checked, danger, separator }` — placed at the pointer, kept inside the
window, and closed by Escape, a second right click or a click elsewhere; arrow keys
and Home/End walk it.

| where | what it offers |
| --- | --- |
| Layout 1 (2D) | actions for the object, sector, wall or vertex under the pointer, plus **Create object**, "place this object type here", fit the view and copy coordinates |
| 3D view | actions for the brush, object or sector the ray hit, **then** the same tail the 2D view has: **Create object**, "place this object type here", import an object file, align, group, lock, duplicate, frame, copy coordinates |
| object tiles and the object list | select, edit its script, assign artwork, duplicate, capture as a scene object, delete |
| asset tiles | assign to the selected object, use as weapon overlay/sky/level music, rename, copy name |
| scene tiles and scene object rows | open the editor, place in the layout, rename, capture, delete |
| event cards | enable, run once, move up/down, delete the rule and its sub-events |
| scene tree rows, scene root and scene tabs | the node toolbar actions, artwork assignment and scene actions |
| sector list | select, set the light level, capture its objects as a scene, copy the id |
| playtest log rows | copy the message or the whole record |

Empty space answers too, so a menu is never missing because the pointer missed a row:
the node tree offers *Add a node* and the scene actions, the inspector offers expand,
fold and clear-filter, the asset browser offers *Show every asset*, *Import a game or an
archive* and *New scene object*, the event sheet offers *Add an event*, the objects bar
offers placing the chosen type, and the scene object list and sector list carry their
own actions.

A right click is told apart from a right **drag**: the layout pans on a right drag
and the 3D view flies on one, so the menu only opens when the button never moved.
That is why both views track `moved` on their drag state instead of using the
`contextmenu` event.

**Create object** is a submenu, and it is on every view menu: the 2D canvas and the 3D
view — a right click in 3D almost always lands on a floor or a brush, so hiding the
entry behind a patch of sky would be absurd.
It lists every `ENTITY_TYPES` entry — so a new object type appears there without
touching the menu — and then **Path (waypoints)**, which starts a route at the clicked
point and leaves the Draw path tool active, so the following clicks extend the same
route until Escape or a right click ends it. Objects land where the pointer is pointing rather than at the view centre.

**What the pointer hits decides which actions come first, never which actions exist.**
Both view menus are one list: `viewActionItems()` in `public/app.js` is the tail every
right click gets, and `mapViewMenu()` pushes the hit's own actions (brush, object,
sector) in front of it. The 3D menu used to `return` after the brush actions, so an
imported Quake or Half-Life level — a level of nothing but brushes — answered a right
click with *Delete brush* and *Draw box brush* and nothing else: no Create object, no
Align, no Group, no Duplicate. A tool that vanished because of what a level is made of
is the same bug as a tool that never existed, and brush levels are now ordinary.

The height a placed object stands at is `placementElevationAt(x, y, fallback)` in
`public/app.js`: a sector's floor when there is one, otherwise the surface the ray hit,
otherwise `brushSurfaceAt()` from `shared/brushes.js`. Without that, placing in a
brush level used height zero, which in a Half-Life map (floors at -1600) is under the
world. `scene-editor.js` `floorPointAt()` keeps the same rule for drops.

An item with `submenu: [...]` opens a second panel beside itself on hover or on
keyboard focus (click on touch, ArrowRight from the keyboard), flips to the left edge
when it would overflow the window, and `Escape` / ArrowLeft step back out of it before
closing the menu. The child panels are part of the same open menu for dismissal
purposes — otherwise pressing an item in one would close the menu before the item
could run.

**One panel at a time.** Every item, with a submenu or not, runs the same
`showItem()`, which drops every panel outside the branch the pointer is in and then
opens the item's own. Hovering *Brush* and then *Create object* shows the second panel
and takes the first away; hovering an ordinary item folds the open panel. Closing on an
ordinary item is safe because a panel is anchored to the row that opened it — its top
is at or above that row, and when it has to be pushed up it is pushed to the window
bottom, so the row is always covered and the way in is a sideways move, never a path
across other items. A panel is matched to the item element that opened it
(`openerOf`), not to its label: two items may share a label.

**Focus is not intent.** The menu focuses its first item as it opens, and a press
focuses the item it is about to click; unfolding a submenu on either opened a panel
nobody asked for (a 3D right click, whose first item is *Brush*, opened that panel the
moment the menu appeared). Only arrows, Home or End set `keyboardNav`, and only a real
`pointerenter` opens a pointer-driven panel.

The menu's `blur` listener is deliberately **not** captured. A `blur` fires on the
element that loses focus and does not bubble, but a capturing listener on `window`
still hears it: pressing an item moved focus, the menu heard its own item blur, and
closed — the item never ran. Only a real window blur should close the menu.

### Asset browser layout

The asset browser is a column of three rows: the import buttons, the *Import as / Filter /
Search* row, and everything below them. Only that third row scrolls
(`.asset-browser-body` in [`public/style.css`](./public/style.css) is a grid of
`auto auto minmax(0, 1fr)`) — with 2,219 assets, one scroll container meant the import buttons
and the filter scrolled off the top, and changing the filter meant scrolling back up first.

Inside it, the category list and the tiles are two columns that each scroll on their own
(`#asset-folders` and `.asset-grid-column`): the list of types is short and always worth seeing,
the grid of tiles is the long part. The help sections — sprite animations, import help and the
sector list, interaction areas, scenes, model import — sit in the tile column *after* the tiles
rather than pinned under them, so a collapsed 215 px dock is all tiles instead of a strip of tiles
above a block of collapsed summaries: the help is reached by scrolling to the end of the list, as
it always was. The hidden file inputs live outside the scrolling body, so a file picker cannot
contribute a grid row.

### PBR materials: preview, then bake

A Doom texture is one picture. A **material** is up to six maps that belong together: base colour,
normal, roughness, metallic, height and ambient occlusion. `shared/materials.js` is the record
(`project.materials`), `server/material-bake.js` is the resampling, and the editor draws the cheap
copies while the project plays the settled ones.

- **The maps are ordinary image assets.** A material only names them (`channels: { baseColor,
  normal, … }`), so reference counting, deletion, packing and the asset browser keep working.
  A surface draws exactly one thing: `assignMaterial` puts the material on a brush face or a wall
  side (`material_middle`/`_upper`/`_lower`) and clears the texture it replaces.
- **Two resolutions per material, one switch.** `channels` is what the project plays with — the
  baked set — and `preview.channels` is the editor's downscale, with its own size stored on the
  material (`preview.size`, one of 64/128/256/512, 256 by default). Each material chooses its own
  pair: a tiled floor can be looked at 64² to the tile while a hero wall is worth 512², and a bake
  keeps the preview afterwards when the preview is still the smaller of the two. The preview assets
  are rewritten in place, so pressing *Preview* again never leaves orphaned images behind.
  `materialDisplay(material, { editor })` is the single place that decides which set is drawn.
  `scale {u,v}` is the material's own tiling, applied to the texture's repeat.
- **Baking settles it.** `POST /api/materials/resample` decodes the PNGs (`pngjs`), averages them
  down (or passes a map that is already the right size through, so nothing loses a generation), and
  answers data URLs the client writes back into the same assets — so every surface keeps pointing
  at the same ids. The preview copies are then deleted and `baked = { size, at }` records what the
  project now holds. A normal map is resampled as a direction (decode, mean, renormalise), not as
  bytes: averaging encoded normals shortens the vector and tilts it.
- **`source` is a link, never a payload.** The authored material (a MaterialCraft project, a folder
  of exported maps) is kept as `{ name, path }` so the creator can find it again; it is never drawn
  and never packed into a build.
- **Detail by distance, tuned in Engine tweaks.** `materialDetailDistance` (768) and
  `materialNormalDistance` (1536) are engine tweaks: past the first a material is drawn as its base
  colour only, past the second it keeps the normal map, and inside the second it is drawn in full.
  `material()` builds the three variants once per surface material and `applySurfaceLod()` picks one
  per merged batch each frame — a distance comparison, not a pipeline change, so a 2000-unit wall
  stops paying for two texture fetches nobody can see.
- **What draws it.** The 3D editor view batches brush faces by material (`brush-batch.js` keys them
  `material:<id>`) and builds a `MeshStandardMaterial` with the preview maps, lit by a hemisphere and
  a key light the view adds only when the project has a material. The play view (and the exported
  game, which shares `render.js`) resolves a wall side's material to its base-colour asset and builds
  a `MeshStandardNodeMaterial` with the normal/roughness/metalness maps, keeping Doom's sector light
  as a multiply on the base colour, so a dark room stays dark and the material still has its
  response. Material maps are always loaded, even in a campaign whose level only lists its own
  assets.

### Textures open in PixiEditor

A project keeps every picture as PNG data inside the document — 734 assets in an
imported game — so handing one to a desktop paint program means putting it on disk
first. `server/pixieditor.js` does exactly that and nothing else: it writes
`<name>-<digest of the asset id>.png` into `data/pixieditor/<project>/`, starts
PixiEditor on that file (its command line opens the first supported image it is
given, `FileViewModel.Owner_OnStartupEvent`), and reads the file back when the
artist exports over it. The digest keeps two flats with the same name apart and keeps
the file stable across a rename, so an editor that already has it open keeps
receiving the same artwork.

The client (`public/pixieditor.js`) is the same three calls everywhere: the asset
browser's tile menu offers **Open in PixiEditor** and **Reload from PixiEditor**, the
artwork picker puts a ✎ on every picture row, and every inspector picture field is
built by `imageAssetField`, which renders the asset list plus the same button. The
button reads the field's value when pressed, so it edits what the inspector currently
shows. A reload is an ordinary `edit()` — `src`, `width` and `height` are replaced and
the change is undoable — so the map, the HUD and events that use the texture redraw
without a bespoke path.

`OPENDLE_PIXIEDITOR` overrides the search (Windows install and Steam library,
`/Applications` on macOS, `PATH`, `/opt`, `PixiEditor*.AppImage` and the Flatpak
`net.pixieditor.PixiEditor` on Linux). A machine without PixiEditor still gets the PNG
written, and the status bar says where it is — the artwork can then be edited by hand
and brought back through the same reload. Only PNG artwork stored in the project is
offered; a sound, a font, a video or a model gets no pencil. The scratch folder lives
under the gitignored `data/`, so nothing is duplicated into `Projects/`.

### Model thumbnails

The asset library shows a snapshot of each model instead of a "3D" placeholder.
Importing a model rasterizes it once with `public/model-thumbnail.js`: it reads
the same embedded GLB the renderer uses, bakes node transforms, decodes the
embedded textures, and draws the triangles into a 128×128 canvas with a z-buffer,
nearest sampling, alpha cutout at 128 and a single Lambert shade, from a
three-quarter view that fits the model's bounding box, on a transparent
background. Only canvas 2D is used, so no WebGL context is created and importing
never disturbs the 3D view. The result is stored as `asset.preview`, a PNG data
URI validated against a 96 KiB cap.

Models imported before this existed, or captured when the browser refused to
decode a texture, are rendered lazily the first time their tile is displayed and
kept in a per-session cache (`modelPreviews` in `public/app.js`) rather than
written to the project. A failed capture leaves the plain "3D" placeholder and
never blocks the import.

### Gravity direction and wall walking

The player has their own up axis (`state.player.up`, world-up by default), so
events can turn gravity onto a wall or a ceiling and let the player walk on it.
Three commands drive it:

- **Player: touching a surface** — true while the capsule is in contact with a
  surface, with a `wall` / `floor` / `ceiling` / `any` choice. Surfaces are
  classified by their *world* normal, so the real floor still reads as a floor
  when the player is standing on a wall next to it.
- **Player: is on the ground / airborne** — the same state Rapier reports, but
  measured along the player's own up axis, so it stays correct on a wall.
- **Player: set gravity direction** — `world` restores normal gravity, and
  `wall` / `floor` / `ceiling` / `nearest` rotate the up axis onto the nearest
  matching contact within `reach` map units. Nothing happens when that surface
  is not there, so a rule never needs a "was it really there" guard.

```text
If  Player: touching a surface = wall
And Player: is on the ground / airborne = airborne
Do  Player: set gravity direction = wall
```

Click **Add wall-walking experiment** in the Engine section of the project tree
(or call the `engine_add_wall_walk_demo` MCP tool) to install a ready sheet
built from those rules: jump at a wall or ceiling to start walking on it, touch
a real floor to fall back to normal gravity, and hold **F** to drop back at any
time. Removing the `airborne` condition makes it purely touch-driven; a
corridor then grabs the player on every wall they brush.

What changes underneath:

- `shared/gravity.js` owns the player frame: the heading/strafe basis for an
  arbitrary up, surface classification, the eye position and the view
  direction. `alignUp` points the up axis at a new surface while *keeping the
  world direction the player was facing*, so a gravity change reads as a roll,
  not a turn (facing straight into the new floor falls back to looking up it).
- Rapier capsules always grow along +Y, so `shared/physics.js` rotates the
  player capsule onto the up axis and slides it by the measured gap to the
  surface, landing its feet exactly where the surface is. Movement and gravity
  are then applied in the player's plane.
- Ground contact, wall contact and the ceiling above are found with short ray
  casts from the capsule (centre, four offsets and eight directions). Each hit
  is reported as a contact *clearance* — the gap between the capsule surface and
  the geometry — which is what "touching" and the action's `reach` measure. The
  probe only runs when the project has a rule that can read a surface, so other
  projects pay nothing for it.
- `public/render.js` puts the camera on the player's up axis, easing the roll
  over ~0.1 s. The weapon overlay is drawn in the screen-space overlay scene, so
  it stays upright. Hitscan attacks fire along `viewDirection`, so the crosshair
  keeps pointing where shots go.
- The up axis is stored in the physics snapshot and in `state.player`, so
  saving mid-wall and loading puts the player back on that wall. Saves made
  before this existed load with world-up.

Limits: Rapier's own autostep and snap-to-ground only understand world +Y, so on
a wall the player cannot step over ledges or stick to descending slopes as
smoothly as on the floor. Sectors, interaction areas, Doom line specials and
pickup reach all still measure height against world-up, and the capsule cannot
pass through a 56-unit gap sideways once it is lying horizontally. Treat this as
a scripting primitive for experiments, not as a guarantee that every Doom map
plays correctly upside down.

### A thing with no artwork is invisible, not grey

Doom draws nothing for a thing that has no sprite: `TNT1`, teleport destinations,
deathmatch starts. The preview used to draw a placeholder billboard in the decoration
colour for those, which is what the grey square 68 units in front of the player on MAP02
was (a teleport destination, thing type 14). A play preview now skips them, and the
playtest log names them once (`N object(s) have no artwork and are not drawn: ...`),
because artwork that is *missing* is an import problem worth seeing. The editor still
draws the placeholder, since the object has to stay selectable.

### Grey boxes get a log of their own

A placeholder is a grey box or billboard drawn where artwork should be, so it is how a
content gap becomes visible — and until now the only way to ask *what* was grey was to
screenshot it. Every such object is now written to `logs/placeholders/`, one JSON line
each, naming it and where it is:

```
Editor drew SecurityCamera (decoration #9025) as a grey billboard: no sprite assigned
  {"x":352,"y":0,"z":0,"sector":"sector31","drawn":"billboard","reason":"no sprite assigned"}
```

The renderer records into a map keyed by object, so an object that stays grey for a whole
session is one line, not one line per frame; `placeholderReport()` hands the list over and
the studio posts it every four seconds, when a preview stops, and on `pagehide`. Both the
editor and the play preview report, and each record says which one it came from. The server
side is the same store the playtest log uses (`server/playtest-logs.js`) with a second
folder and its own endpoints:

| | |
| --- | --- |
| `POST /api/placeholder/logs` | append a batch (session, header, entries) |
| `GET /api/placeholder/logs` | list the sessions that wrote one |
| `GET /api/placeholder/logs/:session` | read one session's log |
| `DELETE /api/placeholder/logs/:session` | remove it |

One wrinkle worth knowing: the renderer cannot resolve a sector while entities are first
added (`sectorOf` is still in its temporal dead zone during the first build), so records are
stored without one and the sector is filled in when the report is built.

### A title map is a screen, not a picture of one

Comparing the studio's menu with GZDoom's for the same map made the remaining gaps obvious:
GZDoom shows a starfield, a painted **LULLABY** logo and cyan menu rows; ours showed a black
rectangle with red text at the wrong size. Four separate things were missing, and each was a
different kind of mistake.

**The logo is a font.** Lullaby's TITLEMAP script does `SetFont(0)` where string 0 is
`"LULLABY"`, then prints a single `"A"`. That is not a typo: ACS `SetFont` takes a *string
index* and GZDoom answers a name that is not a font definition with `CreateSinglePicFont` — a
font whose only glyph *is* the picture. The runtime resolved that string but threw the position
away (`hudMessage` forwarded only the text), so nothing was ever drawn. HudMessages now keep
their coordinates, hud size, colour, font, lifetime and id (an id replaces the message it
names, which is how a counter redraws), the importer loads pictures named by a script's
strings, and `public/acs-hud.js` draws them over the game view at GZDoom's coordinates.

Two smaller bugs fell out of that: `SETHUDSIZE` read its three values in call order instead of
stack order, so `SetHudSize(350, 270)` became 270x0; and `ENDHUDMESSAGE` treated a *negative*
`hudStart` — the "no OPTHUDMESSAGE" marker — as an offset, which lost every parameter of the
scripts that omit it.

**The camera was on the floor.** A title map films itself with a `SecurityCamera` actor, which
is placed with a UDMF `height`. The view read the camera's `z` and `cameraHeight` but not its
`elevation`, so the eye sat at the sector floor, inside the geometry it was meant to film.

**A ListMenu has no backdrop.** The menu builder gave every page an opaque black panel, which
is right for a pause screen over gameplay but hides the map a title menu is drawn over. A
`ListMenu` now has no backdrop, the built-in pages use the game's `DimAmount` (0.8 here) as a
dim instead of a wall, and the dim is skipped entirely on a title map, because that map *is*
the menu's backdrop.

**The menu font is part of MENUDEF, and so is its colour.** `Font "BIGFONT", "Cyan", "Cyan"`
was parsed for the font name, the colour was dropped with a warning, and `BIGFONT` itself
resolved to nothing: a Doom 2 IWAD does not contain it, because GZDoom ships its own fonts in
`gzdoom.pk3` (`ZBIGFONT`, a FON2 lump — the same format the importer already decodes for a
WAD's own fonts). Those fonts are now read from an available `gzdoom.pk3` alongside the actor
table, `BIGFONT`/`DBIGFONT` resolve to `ZBIGFONT`, and the colour is applied as a tint: the
glyph atlas becomes a CSS mask and the element's colour the paint. So the rows are GZDoom's
own big font, in the mod's cyan, at the position its MENUDEF gives.

**One-picture messages are drawn at the picture's own size.** GZDoom's text drawing takes the
glyph scale from the font, not from `SetHudSize` — the hud size maps the *position* — so a
one-picture font occupies as many framebuffer pixels as the picture has, whatever the window is.
That is why the logo fills most of a small preview and half of a 1080p one; the proportions in
a GZDoom screenshot come from the resolution it was taken at, not from a different rule.

**A map's lighting model is part of the map.** `lightmode = 2` in MAPINFO selects Doom's own
curve, where a sector's light number is not a linear brightness: GZDoom's `CalcLightLevel` takes
light 136 down to 87, halves everything below 100, and leaves 192 and up alone.
`shared/light-levels.js` implements that formula and the renderer now applies it per surface,
sprite and collider box, so a map that asks for Doom lighting is drawn the way Doom draws it
instead of with a linear ramp.

**A 3D floor is geometry the map is built from, not an action.** `Sector_Set3DFloor` (line
special 160) tags the sectors that receive a floor and takes its planes from the *control* sector
on the line's front side: GZDoom's `P_Add3DFloor` makes that sector's floor the bottom plane and
its ceiling the top, which is why a mapper raises the control ceiling to lift a platform, and the
line's own sidedef (middle, or upper/lower with flags 16/32) provides the edge texture. Lullaby's
TITLEMAP uses five of these to float the platform the bed stands on, so the import now resolves
them into `sector.threeDFloors`, the renderer draws both planes plus the edge band, and
`collisionMesh` makes the solid ones something you can stand on — `floorHeightAt` returns the
highest solid 3D floor at or below an object instead of the sector's own floor. Two things are
still approximate and are reported per import: a solid 3D floor's surfaces are not clipped out of
the planes of the sector they sit in (that needs a stencil pass), and a translucent 3D floor is
drawn opaque.

**A mod's models are imported, not re-modelled.** MODELDEF and the ZScript that goes with it
are data, so the importer reads them: `Model <Class> { Model 0 "Star.obj" ROTATING
Rotation-Vector 0 0 1 Rotation-Speed 0.5 FrameIndex PLAY A 0 0 }` becomes a model asset on the
actor, and `States { Spawn: PLAY A 1 Rotate; Loop; }` becomes a one-tic frame that calls the
class's own `Rotate` function. `shared/obj-model.js` converts the `.obj` to a binary glTF the
renderer already loads (map units, Z up, swapped into the engine's `(x, z, y)` world order and
re-wound so faces stay outward), `shared/modeldef.js` parses the block, `shared/model-import.js`
attaches the asset and the spin to the actor, and `shared/actor-functions.js` executes the
function bodies — assignments such as `angle += 1` — so a decoration turns because its own code
says so. A statement the interpreter cannot run is reported as an unsupported action rather than
approximated. `Scale` and `Offset` from the block are applied too; a non-uniform scale is the one
thing drawn at 1:1 and said so in the warnings. Two import bugs had made all of this dead: the ZScript parser matched only a
lowercase `class` (Lullaby writes `Class`), and an inherited record dropped its parent's
functions.

OBJ conversion accepts inline comments and valid negative position/UV/normal indices. Invalid
face indices, incomplete faces and coordinates that cannot be represented as finite Float32
values fail explicitly; MODELDEF reports the failed conversion and retains the sprite fallback
instead of installing corrupted or partially stitched triangles. Declared mesh paths take
precedence over basename fallbacks, and ambiguous fallback matches are reported rather than
chosen by package entry order. Converted assets are reused by their payload, never just by a
shared filename, so models from different directories remain distinct.

**A surface that drifts is a thinker, not a recording.** `Ceiling_Waggle` (38) and
`Floor_Waggle` (138) start a GZDoom plane thinker: the plane keeps its original distance, a
scale swells to `amplitude / 64`, and it is then moved by `BobSin(accumulator) * scale` with
`BobSin(x) = sin(x * 180/32 degrees) * 8`, the accumulator advancing by `frequency / 64` per
tic. Lullaby's title map waggles the control sectors of its five 3D floors, and its ACS then
repositions the bed to `GetActorZ(star) + 5` every tic — so the star and the bed float without
either of them being special-cased here. `shared/plane-motion.js` runs those thinkers at 35 Hz,
carries whatever stands on a moving 3D floor, and re-reads each 3D floor's planes from its
control sector, because a 3D floor *is* its control sector's planes rather than a copy of
their heights. Two bugs on that path were the reason imported scripts looked broken:
`SetActorPosition` read its arguments in push order (so an actor landed at `x = fog`), and the
coordinates ACS passes are 16.16 fixed point while the world is in map units.
Riders are matched to each individual solid platform; non-solid planes do not carry
objects, and the player entity and physics body receive only one displacement.
Game saves retain the active waggle thinker as well as the displaced plane heights,
so loading resumes the motion rather than freezing it halfway through.

**A Doom light multiplies the colour you see, not the linear colour behind it.** Doom's colormap
scales palette entries: light 87 draws a surface at 87/255 of its full-light colour. Three.js
samples a texture into linear space and converts back to sRGB on output, so multiplying the linear
value by 87/255 comes out about twice as bright as Doom draws it — measured on the title screen,
the mountain band's mean green was 19.7 against GZDoom's 10.4, and the lower half 6.3 against 1.8.
Raising the light factor to 2.2 in linear space is what makes the displayed result `colour x
light`; the same bands measure 16.4 and 3.9 now. The gap that is left there is the glow band's
area, not its brightness: our `CYAGRA2` strata are thin and bright where GZDoom's are broad and
soft.

**Boom's wall scrollers are not no-ops, and they are how the mountains move.** Line specials
100-103 read as `LS_NOP` in GZDoom's line-special table, with a comment naming them
`Scroll_Texture_Left/Right/Up/Down`, so the importer treated them as doing nothing. They are not
no-ops: `maploader/specials.cpp` turns them into wall scrollers before the table is ever
consulted, `args[0] / 64` units per tic applied to the line's **front** sidedef, and rightwards
scrolling taking the negative. Lullaby's title map puts special 101 with `args[0] = 32` on all
156 linedefs of its 78 mountain walls, so GZDoom slides that entire ridge line half a texture
unit per tic while the geometry stands still. Stripping special 101 from every line in a copy of
the mod stops the movement dead, which is how this was pinned down — four frames with a flat
magenta sky, measuring the rock mask, moved `dx 0, gain 0%` without it and `-220 px` with it.

**What GZDoom itself does, measured.** `node tools/gzdoom/run.mjs titlemap-scroll` reads
`GetTextureXOffset` on every sidedef of the title map each tic (`tools/gzdoom/scenarios/
titlemap-scroll.json`). It reports 78 linedefs — the same 78 the importer classifies — moving on
the **front** side only, on **all three** slots, by exactly −0.5 texels per tic, which is
`args[0] / 64` with `args[0] = 32`. At 35 tics per second that is 17.5 texels per second along the
wall, or about 1.6°/s for a ring 600 units out: the same angular rate a 3440 px GZDoom capture
shows its ridge bands sliding (62 px/s over 38 px per degree).

The trace watches floor and ceiling offsets too (`Scroll_Floor`/`Scroll_Ceiling` move a flat, not
a wall): on the title map nothing moves them — `ODT FLAT` reports no change over the run — so
those 78 linedefs are the whole of the movement in that map.

The renderer bakes each line's scroll speed into its material (so a batch of walls sharing a speed
shares one material) and, each frame, moves the **texture's own offset** of that material by
`speed * tics`. Two numbers on the canvas say whether a map's surfaces are moving at all:
`dataset.scrollTics` is the tic clock, and `dataset.scrollTexels` the offset it has put on the
first scrolled picture, so the ratio of the two is texels per tic. On the title map it measures
`-0.4992` to `-0.5001`, against GZDoom's `-0.5000` from the trace above. The clock follows the
level's own second counter, which is summed from frame deltas (clamped at 50 ms), so on a machine
that cannot hold 35 fps the scroll runs proportionally slower — 33.5 tics per second at 30 fps,
where GZDoom's fixed 35 tic steps would keep the pace. Moving the offset rather than sampling at a shifted coordinate keeps the whole
standard map path — colour, alpha test, wrapping — reading the moved picture, which is what makes
a silhouette cut from its picture's alpha move with the artwork. The arithmetic lives in
[`shared/scrollers.js`](./shared/scrollers.js) rather than inside the renderer, because it is data
in and offsets out and so can be tested without a GPU. Two details of GZDoom's version that are
easy to miss:

- `args[1]` is which texture slots move. `specials.cpp` runs it through `SCROLLTYPE`, which
  returns 7 — all three slots — for any value that is zero, negative, or carries bits outside
  `top|mid|bottom`, and otherwise the value itself. So the usual `arg1 = 0` scrolls the lintel and
  the sill along with the wall, and the renderer applies the scroller to whichever slot it is
  drawing only if that slot is selected.
- The speed is added to the texture *offset*, which a surface divides by `textureWidth * scale`.
  It therefore has to be divided by the same tiled size; dividing by the texture's raw width alone
  would slide a scaled wall at the wrong rate.

**A scenario that names a map used to run MAP01 instead.** `tools/gzdoom/run.mjs` built its
arguments as `"+map TITLEMAP"`, one string per pair; the harness spawns GZDoom directly, with no
shell to split them, so the engine never saw a `+map` command at all and a pwad map fell back to
its own first map. Every trace that named a non-default map quietly measured MAP01. Each `+command`
and its value are now separate arguments, and a scenario can list its own pwads under `files` so
they load before `+map` runs.

**A sidedef offsets each texture slot on its own, and a ring of walls depends on it.** UDMF
lets a sidedef carry `offsetx`/`offsety` for all three textures *and* `offsetx_top`,
`offsetx_mid`, `offsetx_bottom` (and the matching `y` and `scale` fields) for one slot each. The
importer read only the all-slot pair, so `offsetx_mid` was silently dropped. Lullaby's title map
lays its mountain picture out along each ring by hand: all 78 ridge walls carry their own
`offsetx_mid` — 73 distinct values, from −157 to 945 — and none carry `offsetx`. Every wall
therefore started at `u = 0` and painted the same leftmost 79–158 pixels of a 1024-wide picture,
and the ridge line read as the same small peak repeated around every ring: a clean 257 px
periodic repeat on screen, where GZDoom's frame has no period at all. Each side now exposes
`slots: { top, mid, bottom }` with that slot's effective offset and scale, the renderer reads the
slot it is drawing, and a project saved before this change (no `slots`) keeps using the
sidedef-wide values, so nothing else re-frames. The 78 walls now sample 73 different slices and
the range reads as continuous.

**How a picture's holes are made is a property of the picture, and it has to be measured at
full size.** The studio decides between three modes from a texture's own alpha channel: no
transparency at all is drawn opaque, a silhouette with a few anti-aliased edge pixels is
alpha-tested, and a picture that is partly transparent *everywhere* is blended. The first version
sampled a 64x64 smoothed copy, which averages a hard edge into partial alpha: Lullaby's
`DARK_MTA` mountains are 0.002% partial at their real 1024x256 but 4.5% partial once smoothed
down, so the whole ridge line was classified as a glow. Drawn blended with the depth test open,
the near ridge stopped occluding anything — the sky glow behind it showed *through* the rock and
the layers collapsed into one black band. The sample is now taken without smoothing, at up to
256 pixels, so `DARK_MTA` lands on 0% and is cut out, while `CYAGRA2` (80% partial) and
`GRADIENT` (98%) stay blended.

**A sprite sheet with partial alpha is blended, not cut out.** GZDoom's `hw_sprites.cpp` drops
the alpha test when `texture->GetTranslucency()` is set and switches the sprite to
source-alpha blending. Sprites here always used `alphaTest: .5`, so the falling stars' glow became
a hard-edged saturated shape — the bright cyan blotches that filled the top of the title screen.
Sprites are now classified like every other picture and each mode gets its own template
material, because the mode is baked into the material rather than set per entity.

**Merged blended buffers are ordered by how far their surfaces are from the middle of the
level.** A merged buffer cannot be depth-sorted per surface, and three.js orders transparent
objects by their origin — the same point for every batch, so the order was arbitrary. The title
screen is rings of `CYAGRA2` glow behind rings of `GRADIENT` black haze, at the same heights; an
arbitrary order lets the haze paint over glow it sits behind, which is why the ridge lines had no
rim. `flushBatches` now measures each blended buffer's mean radius from the level's centre and
assigns `renderOrder` farthest first, which is the back-to-front order GZDoom draws these
surfaces in. It is an approximation: GZDoom sorts every translucent surface individually, so two
rings at nearly the same radius can still be drawn in the wrong order here.

**A camera actor's eye is not its position.** GZDoom films from an actor at
`Z() + GetCameraHeight()`, and `GetCameraHeight()` is the class's `CameraHeight` or, when it
has none, **half its height** (`r_utility.cpp` uses that expression for every non-player
camera; `actorinlines.h` defines it). A `SecurityCamera` is 16 tall, so the title map's eye is
88, not the 80 the map places it at. Reading only the position put the whole scene eight units
too low, which is why the ridge lines sat below the horizon in our frame while GZDoom's straddle
it. The trace harness now prints the eye it films from (`ODT VIEW <tic> viewz=… campos=…`), so
this is measured rather than guessed: on `TITLEMAP` the player's view sits at `viewz=49`
(floor 8 + viewheight 41) until `ChangeCamera` moves it.

#### Cameras a rule can drive

A camera is an object (`type: 'camera'`) rather than a special mode, so it can be placed in the
level, added to a scene as a **Camera3D** node, spawned at run time, listed in any object picker
and saved with the level. It carries `cameraFov` (horizontal, like GZDoom's `fov`),
`cameraPitch`, `cameraHeight` (the eye above its own height) and, when it should open the level
looking through itself, `cameraActive`. `shared/camera-runtime.js` holds the runtime half:
`shared/runtime.js` answers the commands and advances the glides, and `public/render.js` reads
the same numbers the GZDoom `ChangeCamera` path already used.

Seven actions and two conditions, all documented in [Docs/visual-scripting.md](./Docs/visual-scripting.md)
and offered by the event sheet with a camera picker:

| Action | What it does |
| --- | --- |
| `createCamera` | Makes a camera object at a point, with its own angle, pitch, field of view and name |
| `switchCamera` | Hands the view over; `$player` gives it back to the player |
| `setCameraPosition` / `setCameraAngle` / `setCameraFov` | Point the camera somewhere now |
| `moveCamera` | Eases to a position, angle and field of view over a number of seconds |
| `followCamera` | Rides an object, keeping the camera's eye height above it |

`cameraActive` is an object script's condition ("this object is the view"), and
`cameraFovCompare` reads the field of view the view is actually using, so a zoom rule can wait
for its own end. `viewFov` is what the renderer asks, and it is the camera's own angle when it
has one — a camera with no `cameraFov` films at the game's setting.

Two references keep a cutscene free of editor ids: `$player` is the player's own eyes and
`$active` is whichever camera is filming. Anything else is an id or the camera's name, matched in
that order, so `createCamera` can make "Flyby" and the next rule can switch to `Flyby`.

Behaviours worth knowing:

- **A camera is invisible in play.** It fell through the entity drawing chain to the sprite path
  and drew a missing-texture placeholder; the renderer now returns before any artwork.
- **The projection is built before the eye is**, in two separate `if (!editor)` passes, so the
  camera is looked up once above both. Reading it inside only the second pass threw
  `spectator is not defined` on the first frame.
- **A glide replaces any running glide** on the same camera rather than queuing, so two rules
  fighting over one camera behave like every other action: the last one to run wins. A glide is
  transient (`cameraMoves`) — a save keeps the camera where the glide had got to, which is what
  `test/camera.test.js` pins by saving mid-glide and reopening.
- **A created camera has to survive its own save.** The save loader refuses an entity no project
  placed unless it has a template; `buildCamera` is that template, used by both the runtime and
  `shared/save-game.js`, so the shape a save is checked against and the shape a rule builds are
  the same by construction.
- **A camera that is named but missing is an error, not a no-op.** `requireCamera` throws with the
  event's name, because a cutscene that silently keeps the player's view looks like the feature
  not working.

**A Doom sky is a dome 60 degrees tall, not a sphere.** `SkyVertexDoom` lays the picture's
rows over `maxSideAngle = 60` degrees, and `FSkyVertexBuffer::SetupMatrices` decides where the
picture sits on that dome — with **a branch per picture height**, which is the part that was
missing. Only the `200..240` branch existed: a scale of `1 + ((texh - 200)/200) * 1.17` and a
shift of `(200 - texh) * 57` on a dome 10000 units across. Every stock Doom sky is **128 rows**,
and for that size GZDoom takes the `texh < 200` branch instead: the dome is moved **down 1250
units** and squashed to `texh / 230`. Reading a 128-row sky with the 240 branch lifted it 4100
units, so the horizon sampled the picture's bottom row and everything above it sampled the dark
upper band — the flat black sky seen through barred windows, measured as a single colour
`#131313` across the whole opening. `shared/sky-dome.js` now carries the whole table, the shader
inverts the same transform (`theta = atan2(tan(elevation), scale) - asin(shift /
hypot(tan(elevation), scale))`, `v = 1 - theta / 60deg`), a picture shorter than the dome covers
repeats the way `CLAMP_NONE` does, and Lullaby's 240-row sky still puts **row 197 on the
horizon** — pinned by `test/sky-dome.test.js` alongside the 128-row rows.

**MAPINFO's sky speed is in units per millisecond.** `g_mapinfo.cpp` stores
`speed * (TICRATE / 1000)` and `r_sky.cpp` advances it by `mstime`, so a speed of 0.1 moves the
sky 3.5 texture units a second — 1.23 degrees. Counting ticks and multiplying by the raw speed is
the same arithmetic (`ticks * speed == seconds * 35 * speed`); scaling by 35/1000 as well made the
sky 28 times too slow. Measured from four GZDoom frames 2.9 s apart, the sky translates about
80 px per interval at 3440 px across (0.72 deg/s); ours measures 20 px per 2 s at 1083 px across
(0.94 deg/s).

**A `uniform(0)` is an integer uniform.** The sky's heading, pitch and scroll were built with
`uniform(0)`, so three.js inferred `int` and every value assigned — a scroll of 0.05 radians, a
heading of 1.2 radians — truncated back to 0. The sky therefore never turned with the view and
never scrolled, however right the number fed to it was: measured from two frames ten seconds
apart, the best-fitting horizontal shift was 0 px. They are `uniform(0, 'float')` now, and the
same measurement gives the shift the MAPINFO speed asks for.

**GZDoom's `fov` is a horizontal angle of a 4:3 view, and so is the setting now.** GZDoom's
cvar is *horizontal* with a default of 90; the studio's setting was used directly as three.js's
vertical field, so at 16:9 a 90 became a 90-degree vertical field where GZDoom shows 73.7, and at
21:9 the same 73.7. Everything in the frame was therefore about the wrong size, which is why the
ridge layers sat low and thin.

The conversion cannot divide by the window's real aspect, which is what the first attempt did: it
pinned the *horizontal* angle at 90 and closed the vertical angle as the window widened, so
fullscreen — the widest window most players use — showed the least of the world, and the report
was "fullscreen FOV has changed becoming too small". GZDoom anchors the number to a 4:3 view
(`hw_entrypoint.cpp`: `fovratio = ratio >= 1.3 ? 1.3333 : ratio`) and `VREyeInfo::GetProjection`
derives `fovy = 2*atan(tan(fov/2) / fovratio)` while the camera keeps the real aspect, so a wider
window shows more at the sides. `verticalFov(horizontal, aspect)` in `shared/game-settings.js`
implements that, and the setting's default is 90 to match GZDoom's. A saved setting of 70 is read
as 70 horizontal — narrower than before — because that is what the number always meant. The
setting has a slider in **Engine tweaks** with a readout of the vertical angle and the width a
16:9 and a 21:9 window end up with, and changing it applies to a preview that is already running.

**Fullscreen fills the screen.** The preview stage kept the canvas at 16:9, and an auto-sized
grid row makes `height: 100%` indefinite, so the ratio won: a 2000 px wide screen got a 1125 px
tall canvas inside a 1010 px window and the bottom of the status bar sat below the fold. The
canvas now takes the screen's own size, which is what GZDoom does and what a field of view that
widens at the sides is for.

### Controllers: PS5, PS4, Xbox and anything with the standard layout

A controller is not a second input system. `shared/gamepad.js` reads the pads the browser exposes
and answers with **the same key codes the keyboard produces**, so a pad drives every event, ACS
`GetPlayerInput` bit, weapon slot and menu row that already existed — with no controller code in
the runtime, the event sheet or the HUD. `PAD_DEFAULT_ACTIONS` is that translation: a button names
the **action** (Doom's key code for it) and `settings.bindings` decides which physical code that
action answers to today, so rebinding Forward to the up arrow moves the left stick with it.

The layout is the one browsers guarantee — `mapping === 'standard'` — which DualSense, DualShock 4,
Xbox One/Series and Switch Pro all report on Windows, macOS and Linux. The `id` string is used
only to name the controller and to label its buttons (`padLabels`), never to decide how a press is
read: calling the confirm button "A" on a PlayStation pad would be wrong on half the controllers in
the world. A pad that reports a **non-standard** mapping is left alone and says so, rather than
having its buttons guessed at — a button that means "jump" on one device and "pause" on another is
worse than a pad that does not respond.

Three separate mechanisms, deliberately:

- **The sticks are keys.** The left stick is `KeyW`/`KeyS`/`KeyA`/`KeyD` held while it is pushed,
  through `stickDirection` with hysteresis (pressing takes more travel than releasing), so a stick
  resting on the threshold cannot chatter.
- **The right stick is not.** It feeds `lookPlayer` continuously, scaled by the frame time so the
  view turns at the same speed on a slow machine and a fast one, and by both the stick's own look
  speed and the mouse sensitivity — one slider then turns the view at one speed whatever is in
  your hands. Inside the deadzone `shaped()` returns exactly zero, because a view that drifts
  while the stick is untouched is the complaint every controller port has to answer.
- **A menu is a third context.** Menus are driven through the DOM (a row is focused, then
  clicked), so `PAD_MENU_ACTIONS` gives Cross `Enter` and Circle `Escape` there — and Circle must
  *not* mean Escape while playing, or using a door would open the pause menu. Both the keyboard
  handler and the pad call one `handleMenuKey`, so a press cannot arrive twice.

Rumble is an **event**, not an inference: `rumbleController` pushes a request and the page that
holds the controllers plays it through `vibrationActuator.playEffect('dual-rumble', …)`. The
engine does not decide that being shot is worth a buzz — a game does, in a rule — and the request
is transient state (`state.rumbles`), cleared every frame like `state.sounds` and excluded from
saves.

Settings live in **Engine tweaks** (`gamepadEnabled`, `gamepadDeadzone`, `gamepadLookSensitivity`,
`gamepadInvertY`, `gamepadRumble`), which is where browser-build settings already live: an imported
game's classic Doom options page has no Controls screen at all. The generated menus also get a
**Controls → Controller** page with the same controls and a `game:controller` readout, so a project
built in the studio can show which pad is plugged in without opening the editor.

### A weapon's wrist runs behind the status bar

Doom draws psprites inside the **view window**, which is 168 of the 200 units tall when the status
bar is showing, and whatever falls below that window is covered by the bar. A patch's offsets
describe that: `PISGA0` is 62 rows tall with its anchor 106 rows down, so its last row lands on row
168 — the wrist is *cut off* by the bar, not resting on it. Standing the sprite on top of the bar
instead leaves the wrist floating in mid-air with a gap under it, which is what the first attempt
at "weapons hidden by the HUD" produced.

That report was really about the canvas, not the weapon: fullscreen kept the canvas at 16:9, so a
2000 px screen got a 1125 px tall canvas in a 1010 px window, the HUD laid itself out against the
canvas and the bar was drawn across the middle of the visible picture with only a sliver of gun
above it. Filling the screen fixed the picture; the sprite anchor was right as it was.

### Static world surfaces are merged, not one mesh each

A fragment of every wall quad and every floor/ceiling triangle used to be its own
`Mesh`. An imported level therefore had 12,419 of them, and the frame cost was per
*object*, not per pixel or per material: on a synthetic 4,096-sector grid the same
25,000 triangles rendered at 85 ms/frame, and neither halving the resolution nor
collapsing hundreds of materials into one changed that. Measured per object, the
WebGPU backend (and its WebGL2 fallback) spends about 6.5 µs per drawable per frame.

`shared/surface-batch.js` collects the same records the world builder already produced
and merges them into pieces of 2,048 quads, one buffer set per material. The same grid
now issues 12 buffers and draws in 0.2 ms; 3D load fell from 2.3 s to 0.44 s. Two
things had to move with the merge:

- **Sector light is a vertex attribute**, because one sector can no longer own a
  material. `surfaceLight` is written per vertex and multiplied into the shaded colour
  with a small floor so a dark sector still reads.
- **Picking follows the triangle.** A merged mesh carries `userData.selectionRanges`,
  and `selectionAtTriangle` binary-searches `hit.faceIndex` back to the wall or sector
  that produced it, so clicking the world still selects the same thing as before. A
  ceiling hidden by the `ceilingCut` uniform is skipped by the picker, since the cut
  happens in the shader and the mesh stays in the ray set.

Five tests in `test/surface-batch.test.js` pin the merge, the removal path (an emptied
piece is reported so its GPU buffers are dropped), the piece cap, the triangle-to-
selection mapping and the 32-bit index switch past 65,535 vertices. Visual parity was
checked by rendering Doom II MAP01 before and after and comparing screenshots.

### Object-attached visual scripts

The event editor combines a Construct-style conditions/actions table with
GDevelop-style dropdown editing. Select **All events**, **Scene only**, or an
object in **Show scripts for**. Adding a rule inside an object's sheet assigns
that object as owner. In the all-events/scene views, new rules are scene-wide;
each rule's **Owner** dropdown can reassign it.

Use **+ AND condition** to require several conditions, for example *Player is
near This object* AND *On key pressed E*. All conditions must match in the same
runtime step. A scene-start condition only matches the initial step; combining
it with a key press does not wait for that key later.

**This object** targets the owning instance in proximity, destroy, position and
angle operations. Other targets can be picked explicitly by name. Removing an
owner stops its rules from running, including later rules in the same step,
but the remaining actions in the currently executing rule still finish.
Actions targeting an already destroyed object have no effect. Global and
object-local variables support numbers, text and booleans; object-local
values belong to individual instances and sub-events inherit their owner.

Scene and object events share one global execution order, shown by the row
numbers. Filtering does not change execution order. Up/Down swaps a row with
the next visible rule in that direction; hidden rules keep their positions.
Position and player teleport actions place objects directly without a collision
check. Angles are absolute degrees, not per-frame increments.

Deleting an object in the editor also removes its owned rules (with confirmation
when it has rules). References from other objects or scene rules block deletion
until removed. Undo restores both the object and its scripts. Removing an owner
or retargeting a rule to the player cannot leave invalid **This object** destroy
actions: validation rejects the edit and explains the problem. Change the action
targets first if you want to detach a rule to the scene.

Existing version-1 projects remain valid without migration. Rules still store a
primary `condition` and `actions`; optional `ownerId` attaches a rule to an
existing entity, and optional `conditions` holds up to 15 extra AND conditions.
`entityId: "$self"` resolves to that rule's owner. These fields survive browser
drafts, undo/redo, exports, server saves, MCP and DeepSeek drafts.

This is **instance-owned event-sheet scripting**, not a node-graph editor or the
complete Construct/GDevelop event engine. Nested/sub-events, OR groups, families,
automatic instance picking, expressions, reusable behavior templates and
Construct/GDevelop project import are not implemented.

### Import Freedoom and images

1. Put a legally obtained complete WAD in `Projects/`. Click **Local WAD library**,
   choose `freedoom2.wad` and a map, then **Import map & assets**. Alternatively,
   **Import WAD + assets** uploads a WAD selected from your computer. Import
   replaces the current project but can be undone; save/export your edits first.
2. **Play world** previews the imported map with its materials, playable combat
   and reconstructed WAD status bar. Editable nine-weapon, enemy, sound, inventory,
   ammo, key and pickup rules are installed automatically. Weapon frames for fists,
   pistol, shotgun, super shotgun, chaingun, launcher, plasma, BFG and chainsaw
   are imported when present. Number keys 1-9 select owned weapons (8=chainsaw,
   9=super shotgun). Full GZDoom weapon/actor state-machine fidelity is still
   incomplete. Per-weapon overlay
   assignments can be edited in **Environment & variables**.
3. In **Assets & sectors**, choose **Import as** and import ordinary PNG, JPEG or
   WebP images. Files must be at most 6 MiB and 2048x2048; up to 64 per batch.
   They are normalized to embedded PNG images, including alpha transparency.
4. Select a wall or object to assign an image in Properties. Click inside a
   sector's floor in the layout, or choose it from **Assets & sectors**, to edit
   its heights, surfaces, light level (0–255) and sky ceiling.
5. **Environment & variables** selects a solid sky color, Doom-style repeating
   sky, 360-degree panorama or a six-face skybox (`px,nx,py,ny,pz,nz` in renderer
   world axes: +Y is up). Import cube faces as Sky images and assign all six.
   A skybox takes priority over the panorama; use the provided button to remove
   it. Sky backgrounds show through sky-enabled ceilings and beyond geometry.
6. Place a Light object and edit its color, intensity and radius in Properties.
   Point lights contribute distance-attenuated color to surfaces and sprites;
   they do not cast shadows or test wall occlusion, so light can bleed through
   walls. Moving/removing light objects via visual scripts updates illumination.

Asset PNGs are embedded in portable project JSON, not linked to the local WAD.
User PNG weapon images are centered at the bottom; imported Doom weapon patch
offsets use the original 320x200 overlay coordinate system. Sprite offsets and
transparency are preserved; user sprites are bottom-centered by default.

### Imported classic WAD HUD and inventory

Both local-library and uploaded WAD imports decode `STBAR`, `STARMS`,
`STTNUM0..9`, `STYSNUM0..9`, `STGNUM2..7`, `STTPRCNT`, `STKEYS0..8` when
available, and the standard `STF*` face patches. Data comes only from the
user-supplied WAD, decoded with its first `PLAYPAL` palette. No game artwork is
bundled. Signed patch offsets and transparency are preserved, including in the
generated face atlas.

The HUD is authored in classic **320x200** screen coordinates: the status bar
occupies the bottom 32 design pixels, reserves matching space above it for the
game/weapon view, and uses nearest-neighbor images. On widescreens it stays
centered with backing at the sides instead of stretching the face/artwork.
Change **Reserve view bottom**, anchors, scaling or **Pixelated images** in the
HUD designer. All fields, icons, digit fonts, face clips and rules remain ordinary
editable project content, saved/exported with the scene.

- Large red digits show selected ammo, health and armor; small yellow digits
  show all four ammo reserves and capacities. Weapon slots change between gray
  and yellow based on ownership. All six key/card/skull states are real inventory
  flags. Combined-key patches are used if present; otherwise the skull icon
  takes precedence over its same-color card when both are owned.
- Five pain-band idle-face clips use the WAD's three look frames. Editable
  **Engine / HUD** groups select expressions for normal idle, hurt, left/right
  damage, heavy-damage ouch, new-weapon grin, sustained attack, invulnerability
  and death, then choose their frames. Thresholds and priority are visual rules:
  later matching expression rules win. This is **not exact Doom/GZDoom face
  timing/RNG** or a port of its mugshot state machine.
- **Engine / Pickups** contains type/proximity parent events and nested
  benefit-check/collection events. Imported rules cover loose/boxed bullets,
  shells, rockets and cells; the seven weapon pickups; all six card/skull keys;
  stimpacks, medikits, health/armor bonuses, soulspheres, green/blue armor,
  megaspheres and backpacks. Consumed instances are removed. Health/ammo pickups
  at their caps remain, and a backpack doubles capacities only on first pickup.
  These are editable prototype rules, not skill-scaled/network-compatible Doom
  pickup semantics. Every item says what it was, the way Doom prints its `GOT*`
  pickup message: each collect rule starts with a `showMessage` action ("Picked
  up the armor.", "You got the shotgun!"), and `upgradePickupMessages` adds them
  to a campaign imported before they existed. **Every item also flashes the view
  as it is taken** — `startPickupFlash` runs a third of a second wash in the
  colour `PICKUP_FLASHES` gives its family (green for health, blue for armor,
  yellow for ammo, white for weapons, the key's own colour for keys, lilac for
  the blur sphere), started where the item is removed and composed into
  `screenTint` beside the power-up tints and the red of a hit. Vanilla Doom shows
  nothing on screen for those items at all, only a sound and a face blink, which
  reads as a pickup that did nothing; the flash is the acknowledgement. A
  power-up keeps its own long tint instead. The invulnerability sphere,
  berserk, the radiation suit, the blur sphere and the light-amplification
  visor are picked up as well: they start a clock in `playerStats`
  (`invulnerable`, `berserk`, `radiation`, `invisible`, `lightamp`, in seconds) that
  `advancePowerups` counts down, and the view is tinted from that clock by
  `powerupTint` — white and strobing for the sphere, red fading with the
  strength, green for the suit — so the picture ends exactly when the power-up
  does and a save carries how long is left. A script's own fade and a power-up's
  tint are mixed by `screenTint` rather than one replacing the other, so a level
  that left a fade hanging can no longer hide a power-up. Berserk sets health to
  100 when it is lower (`max(player("health"), 100)`) and never lowers it; its
  punch-damage bonus is not modelled. The blur sphere has no tint in Doom either:
  it makes `enemyHitscan` fire wide while its clock runs, which is what makes the
  player hard to hit. **Being hit reddens the view**, the way `ST_doPaletteStuff`
  does it: `recordDamage` adds to Doom's `damagecount` (capped at 100),
  `advanceDamage` drips it away a tic at a time, and `damageTint` maps the count onto
  Doom's eight red palettes — so a 20-point hit is a light red for half a second and a
  rocket is a strong one for three. It is drawn over a power-up's tint and under a
  script's fade by `screenTint`. The light-amplification visor brightens the view instead of
  tinting it: its clock drives the `lightBoost` uniform the surface shader takes the maximum
  of with each surface's sector light, so everything is drawn at full brightness for its two
  minutes, which is the whole of what the visor does. Only the computer map is left
  unimplemented — there is no automap for it to fill in — and it is reported in import notes
  when a level places one. `Powerup.Color` is
  not imported, so the tints are Doom's own (`InverseMap` white for the sphere, the
  berserk palette red, green for the suit); a mod that asks for `GoldMap` gets the
  Doom look instead. Granting `invulnerable` through scripts displays the god face
  and bypasses the damage action.
- **Engine / Input** has owned-weapon selection events. Initial inventory is
  fists/pistol, 50 bullets, zero other ammo/keys, with capacities 200/50/50/300.
  `setWeaponOwned`, `selectWeapon`, `setKeyOwned`, `addAmmo`, `giveBackpack`,
  `setPlayerStat` and `setPlayerFace` are available in visual scripts/MCP.
  Conditions include `weaponOwned`, `weaponSelected`, `keyOwned`,
  `backpackOwned`, `ammoBelowCapacity`, `entityDoomType`, `playerFeedback`,
  `playerFace` and `hudAnimationPlaying`. Selecting an unowned weapon reports an
  error; input rules guard ownership. Removing a selected weapon requires first
  selecting another owned weapon. Inventory resets on each Play.
- `damagePlayer` optionally accepts `direction: front|left|right|self` (default
  front). `playerFeedback` exposes damage amount/direction for one second,
  continuous primary-fire hold time and recent new-weapon pickup. Direct
  health-stat loss also feeds damage feedback. Actual enemy attacks and weapon
  projectiles still need separate mechanics.

Missing optional patches produce explicit import warnings. Incomplete digit
sets use readable text; missing face expressions use available idle frames.
Without `STBAR`, the importer installs the generic editable OpenDLE HUD and
reports why. Present-but-malformed patches fail validation/import rather than
silently discarding corrupt data. Geometry-only imports without an image
encoder use the generic HUD with an explicit image warning.

### Import budgets, and what they are not

Every size guard lives in one place, `shared/limits.js`, and none of them is a Doom
limit: they exist so a malformed or hostile file cannot exhaust memory. The studio
accepts maps and games far past what the original engine could load, because
community megawads routinely pass 20 000 linedefs and mod archives are commonly a few
hundred megabytes:

| budget | value |
| --- | --- |
| map records | 200 000 vertices / 200 000 linedefs / 400 000 sidedefs / 100 000 sectors / 100 000 things |
| UDMF | 800 000 blocks, 64 MiB TEXTMAP, 128 MiB provenance |
| a game | 512 levels, 512 MiB of level data |
| an archive | 256 MiB file, 512 MiB expanded, 50 000 entries |
| assets | 12 000 per project, 96 M decoded pixels per import, 4096x4096 per image, 192 MiB of embedded image data |
| text and scripts | 8 MiB text lumps (MAPINFO, MENUDEF, SBARINFO, FON2...), 32 MiB BEHAVIOR and ACS libraries |
| events | 16 384 rules |

The numbers reach the user through the shared module, so a message never quotes a
budget the code no longer uses.

### Current compatibility limits

WAD import preserves vertex positions (inverting Doom's Y axis), sector heights,
light levels, sidedef offsets, per-surface texture scale and upper/lower pegging
flags. Texture scale is the pixel-density control: `sector.textureScale` covers the
floor and ceiling, `side.textureScale` the upper/middle/lower faces of one sidedef,
and 2 draws the artwork twice as large (one tile spans twice the map units) while
0.5 doubles the density. UVs are computed in one place (`shared/uv.js`:
`flatUv`/`wallQuadUv`) so the two cannot drift apart, UDMF `xscale`/`yscale` and
`sidescalex_mid`/`scaley_mid` import as that single uniform factor, and the surface
signatures include it so a change rebuilds only the affected sector or wall. Two-sided walls
render upper/lower spans around sector openings and optional alpha-masked middle
textures. Floors support concave polygons, holes and disjoint islands.
Duplicate coincident boundary vertices/edges are normalized for triangulation.
Open/non-polygon helper sectors are explicitly warned about and flagged
`wallsOnly`: metadata and walls remain, floor/ceiling surfaces are omitted.
In the supplied Freedoom file this affects MAP10 sectors95/113/114/128/130 and
MAP28 sector1020. **32/32 maps import**, but this is not a guarantee of perfect
rendering or playable traversal in every map; MAP01 is browser-tested.

The first player-one start and single-player thing placement are used. Skill
flags are retained; New game selects them (Play level defaults to skill 4
unless this browser has saved a different difficulty).
Flats are square palette images of 32, 64, 128 or 256 pixels; a 128x128 or 256x256
flat used to be rejected as malformed, which broke any modern replacement flat.
An archive entry that this reader cannot decompress (bzip2, LZMA) or that is
encrypted is skipped by name with an import warning instead of failing the whole
archive, so one unreadable file no longer makes an otherwise importable mod
unusable. TEXTURES patch options (`FlipX`, `Rotate`) are reported instead of drawn
untransformed. Sixteen-angle sprite frames are recognised now: GZDoom's rotation
character runs `0`-`9` then `A`-`G`, and requiring `0`-`8` dropped every such frame,
which froze the animation of the frames that did parse.

Common monster/pickup/decoration thing types map to imported sprite-frame clips.
Unknown types remain visible colored placeholders. Recognized lamps import as
light objects, with added approximate warm point lights for the first 16;
sector light values are retained throughout. Enemy chase avoids walls and other
living enemies; player-vs-monster body blocking and full actor physics are not supplied.

**Not implemented:** generalized sector movement,
remaining linedef/sector specials, full weapon/combat behavior,
complete monster behavior, music, Doom timing/demo fidelity, multiplayer, advanced UDMF semantics,
ACS, DECORATE or ZScript. Rapier supplies player gravity/collision; inventory,
basic pickups, weapons, enemy combat, classic moving sectors and sound playback use editable events, not exact Doom
semantics. Closed/inverted-height doors remain closed; teleports remain direct
placement. This is not a Doom-equivalent game conversion. Classic Doom, Hexen-format
binary and UDMF geometry all import natively; UDMF keeps its source properties
and every format reports the remaining behavior gaps explicitly. Standalone WAD import still needs a complete base asset
set. Package map import can explicitly layer one base IWAD under package
resources; arbitrary multi-mod load orders are not implemented.

### A real GZDoom package imports: the parsers stop refusing stock files

Four defects made whole archives refuse to import, and each was found by importing the
packages under `Projects` rather than a fixture:

- **MAPINFO episodes.** Stock Strife MAPINFO writes `episode MAP02 teaser MAP33 { ... }`,
  and GZDoom also accepts `episode = "MAP01"`. The reader took the token after `episode`
  as the map name and then demanded `{`, so `teaser` was read as the name and the file
  failed. The name is now read after an optional `=`, whatever stands before the block
  (`teaser <map>`, `teaser = <map>`) is skipped, and a missing block is still refused —
  stopped at the next top-level keyword rather than swallowing the following definition.
- **Repeated includes.** gzdoom.pk3 includes the same shared MAPINFO from every game's
  file, so `common.txt` was scanned a dozen times. Its episodes are the same however it
  arrives, so each source is read once; the source budget now counts distinct files
  (21, 107 KB) instead of include chains, which used to exceed 2 MB and refuse the file.
- **SBARINFO mugshot states.** `{ST00, ST01, ST02} 17;` is a braced *value* — a mugshot's
  three directional faces — not a nested block. Reading it as a block ended the statement
  at `}` with no semicolon and failed every stock gzdoom/zandronum status bar.
- **TEXTURES patches from another IWAD.** A widescreen-graphics package composes title
  patches out of artwork only some IWADs carry. Composition is lazy, so the throw surfaced
  the moment a texture was first requested and aborted the import of everything else. A
  definition whose patches neither the package nor its base provides is now skipped with a
  note (a name-only test, so nothing is decoded to find out).

Two smaller ones came with them: `OptionMenu "OptionsMenu" protected` (how gzdoom.pk3
protects its menus) was read as the opening brace, and a stock MENUDEF's 78 menus tripped a
64-menu cap. The cap is 256 — it bounds a parse, not a real menu — and translation now
*measures* each menu by translating it and rolling back the elements, events, pages and
selectors it made when they do not fit, so a big MENUDEF loses its tail instead of aborting
at the last check. That also replaced one "not translated" page per unresolved submenu with
a single shared notice: a package with many unsupported submenus was spending its HUD
element budget on near-identical screens.

Measured over every package in `Projects`, all 13 now import (before: three refused and one
aborted at the final check):

| package | result |
| --- | --- |
| Lullaby.pk3 | 4 levels, entry TITLEMAP, 1835 assets, 232 HUD elements |
| GZPT.ipk3 (standalone) | 2 levels, entry PT01, 366 assets |
| Furdoom, ascentoftitan-1-1 | 17 and 13 levels, their declared base and entry |
| intoOblivion/gameData.ipk3 | 1 level, 153 assets |
| gzdoom.pk3, zandronum.pk3 | 32 levels of the base campaign, 498 and 370 HUD elements |
| brightmaps/lights/game_support/widescreen packs | 32 base levels with their added assets |

A package that declares no game title is now named after its archive (`gzdoom - imported
package`) instead of the shared placeholder "Imported package game", which was identical for
seven of those. The name travels as its own field so an upload's file name cannot be
mistaken for a library entry.

### Half-Life movement and surf

A project can run Half-Life's movement instead of Doom's. `shared/source-motion.js` is a
translation of `CGameMovement` from the Source SDK 2013 (`src/game/shared/gamemovement.cpp`,
`movevars_shared.cpp`), and the scriptlet installs the rule that switches to it plus two surf
ramps to try it on.

**The algorithm, and why the order matters.** Friction multiplies the velocity the player
already has, then the thrust is added, capped at the shortfall *along the wish direction*
rather than at a top speed — so a player already going faster than they asked for is not slowed
by holding the key. Air acceleration caps the shortfall at `GetAirSpeedCap()` = **30** while
computing the acceleration from the *uncapped* wish speed. That asymmetry is the whole of
air-strafing and bunny hopping: you can never add more than 30 units/s along the direction you
hold, but by turning that direction you keep the speed you have and add more on the new
heading, so the total grows.

| | Source default | where |
| --- | --- | --- |
| `sv_friction` | 4 | `movevars_shared.cpp` |
| `sv_stopspeed` | 100 | the floor friction bleeds at, so a player stops instead of creeping |
| `sv_accelerate` | 10 | ground acceleration |
| `sv_airaccelerate` | 10 | **the surf scriptlet installs 100**; surf servers use 100–1500 |
| `sv_maxspeed` | 320 | the wish speed the input is clamped to |
| `sv_gravity` | 600 (Unit) / 800 | Half-Life 2 runs at 600 |
| jump | 160 (Unit) / 268.33 | `sqrt(2 * gravity * height)` |
| `sv_maxvelocity` | 3500 | applied per axis |
| air speed cap | 30 | `GetAirSpeedCap()` |
| standable slope | 0.7 normal z | 45.573°, the angle surf maps are built around |

**Surf is not a feature of the movement code; it falls out of two of its rules.**
`CategorizePosition` refuses to call a surface ground when its normal's z component is below
**0.7** (45.573°), and a player who is not on ground gets no friction. So on a steep ramp the
player is permanently airborne and frictionless; gravity keeps pulling them into it;
`ClipVelocity` projects the velocity *along* the ramp rather than stopping it; and air
acceleration adds speed along the direction being held. Downward speed becomes speed along the
ramp, and then speed back up it. That is the whole trick, and it is why raising
`sv_airaccelerate` is what turns a slide into a surf.

**The scriptlet sets up surf, it does not leave it to the reader.** Half-Life's own
`sv_airaccelerate` is 10, which allows drifting but not steering: a line down a ramp cannot be
held, so speed cannot be built by turning into the surface. The `source_movement` rule the surf
scriptlet writes therefore carries `airAccelerate: SURF_AIRACCELERATE` (**100**, the classic
surf-server value) rather than `SV_AIRACCELERATE`, and every other field stays Half-Life's. A
project set up before this keeps 10, so `upgradeSurfAirAccelerate` runs when a project is opened:
it raises a rule that is **still at the untouched default** and leaves any value a mapper chose
(10 by hand, 800, 1500) alone, marks the project dirty and says so. Install
[the scriptlet] to a fresh project and the number is right from the start; open an old one and it
is corrected on load.

**Surf is a slope, not a switch — 45.573 degrees.** `CategorizePosition` calls a surface ground
when its normal's z is at least **0.7**, which is the steepest a player can stand on. Under that
the player has friction and ground acceleration and is simply walking up or down a hill; over it
there is no friction at all and the face is a surf ramp. Measured on the same ramp at seven angles:
30/40/44/45° are ground on 24 of 24 tics and the speed settles at the 320 run speed; 46/50/60° are
ground on **0** of 24 tics and a surfer strafing the face with a 200-unit entry reaches 317, 334 and
371. A mapper's 40 degree "surf ramp" is therefore a walkable slope, and was in Half-Life too — the
ramp properties panel now says so in as many words under the angle field rather than leaving it to
a footnote.

**Holding forward is not surfing; strafing is.** On a steep face the input that matters is the one
that runs *along* the wall: the view is turned so that `A`/`D` points down the ramp. Both lines were
measured (and are now covered by `test/source-motion.test.js`): a strafing surfer keeps every unit
and gains speed, holding forward runs down the fall line and also keeps its speed, and the two steer
measurably differently. Holding the key that points *up* the face is what kills a run — the wish
direction is then up-slope, `AirAccelerate` can add as much as `wishspd - currentspeed` (which is
large when the velocity points away from the wish direction), and the part pointing into the face is
discarded by `ClipVelocity`. That is the same in Source, and it is why surfers talk about holding
the right key.

**The move is Source's own, run on the tic clock.** Rapier's character controller is a good
general slide solver but it is not `TryPlayerMove`: it refuses to move along a surface steeper
than its own slope limit, it reports the *distance* it managed rather than the velocity, and it
owns a vertical axis the movement model cannot see. Surfing needs all three the other way round,
so the Source model does not use it. `shared/try-player-move.js` is a translation of the
algorithm — `tryPlayerMove`, `categorizePosition`, `stepMove`, `stayOnGround`, `playerMove`,
covered by `test/try-player-move.test.js` — and `shared/physics.js:movePlayer` is the `trace` it
sweeps with.

*The model owns the whole velocity, `z` included.* `TryPlayerMove` carries `velocity[2]` through
every collision and **projects it onto each surface it meets**, which is what turns a fall into
speed along a ramp and that speed back into height. Giving the vertical axis to the collision
world instead reset it every tic, so a run died the moment a ramp handed the player onto a floor.
Gravity and the jump button are applied by the model, once per tic, before the move.

*One `TryPlayerMove` per tic, and nothing else decides how many.* Every collision clips the
velocity, so splitting a tic into substeps clips more often and a ramp hands back a different
speed. Splitting the move on the *frame's* length made the same ramp cover 173 units in a second
at 35 frames and 210 at 174 — the frame rate silently changing how fast a surfer accelerates.
`state.physics.movePlayer(dt)` is now called once per player tic with `dt = 1/35`, and the world's
own bodies still advance on their own 1/60 clock inside it. `the run speed does not depend on the
frame rate the game is drawn at` drives one second of the same run at 35 and at 174 fps and
requires the two to land within a tic of travel of each other.

*Sweeping from rays, because the shape cast is not trustworthy here.* `world.castShape` answered
the same question differently from call to call in this build, while `castRayAndGetNormal` is the
call the engine already trusts for bullets and ground checks. A capsule is a row of spheres, and a
sphere's contact with a plane is exact: a ray travels `t` to the plane, the centre stops a radius
short of it, and because the distance falls linearly along the ray that is
`t - r / (n · -dir)`. Two details make it usable at speed: the ray is cast **past** the move
(`SWEEP_REACH`), because a sphere touches a surface before its centre covers the distance to it —
casting only as far as the move is why a player crossing a surf ramp at speed went straight
through it — and every trace **stops `DIST_EPSILON` short** (1/32), because stopping exactly on a
surface leaves the next trace starting inside it, where a ray along the surface answers as a hit
at zero distance and every move is refused.

*Ground is asked about through the hull.* A capsule's footprint is its centre line, so a player
standing beside a 16-unit step would find only the floor under them and never step up — it walked
into the step and stopped. Source traces the **player hull** for `CategorizePosition`, `StepMove`
and `StayOnGround`, and a hull is four corners, so those three traces also cast from the four
corners of the hull's base (`{ footprint: true }`). That is what makes stairs walkable again:
measured on three 16-unit steps, the player climbs to the top one and crosses it. `tryPlayerMove`
itself keeps the capsule, because a capsule rests *on* a slope instead of cutting into it and a
box footprint cannot — an axis-aligned box on a 50° face is buried in the ramp up to its own
width.

*Jumping out of a newly-found floor.* Source refuses to call a player grounded when
`velocity[2] > 140`, and the ground probe is 2 units, not `sv_stepsize`: with a deeper probe a
player who had jumped was re-grounded a frame later, `StayOnGround` pulled the capsule back and
the jump rose 4 units. A standable floor also holds the player up — the fall gravity asked for is
answered by the floor rather than added to a slide down it, or every walkable slope becomes a
chute that friction cannot offset, because the downward velocity only becomes downhill speed
*after* friction has run.

**Ramps.** A surf ramp is a box rotated about a horizontal axis, which needed one engine
change: a collider now follows `modelTilt`, so the thing you collide with and the thing you
see are the same tilted box (`shared/source-motion.js:tiltQuaternion`). `surfRampGeometry`
computes the lift that puts a tilted box's *bottom edge* on the floor rather than half burying
it, and the width defaults to 128 rather than a surf map's 256 because a 50° ramp rises by
`width × sin(50°)` and 192 units of width pokes through a 128-unit ceiling — a ramp that
reaches outside the room is one the player stands on the ceiling next to, which is exactly the
bug the first version had.

**Jumping.** The history is worth keeping because it was reported as "jump no longer works"
after the surf scriptlet was installed: Half-Life's `sv_jumpvelocity` is 160, which rises 2.7
units in one sub-step, and the character controller's snap-to-ground (`GROUND_SNAP`, 4 units)
pulled the player straight back down while the ground test still said they were standing, which
reset gravity. The controller is no longer in the Source model's path at all, so the snap cannot
eat a jump; what remains is the two rules above — a rising player is never grounded
(`velocity[2] > 140`) and the ground probe is 2 units.

### Ramps are their own kind of object

A surf ramp is `type: 'ramp'`, not a decoration wearing a tilt, so that what a mapper edits is
what the engine builds. An entity of that type carries `ramp: { slope, length, width, height,
facing }` and **everything else is derived** by `normalizeRamp` in `shared/ramp.js`: the collider
box, the tilt it is drawn and collided with, and the height it sits at. Nothing else is allowed to
set those, so a ramp cannot be drawn as one shape and collided as another — which is how a ramp
ended up a floating plank over a gap before.

- **`slope`** is degrees. Above 45.573 the engine stops calling the surface ground, so the player
  slides instead of walking: that is the whole of what makes a ramp surfable, and it is why the
  type is worth having rather than a rotation field.
- **`length`** is the ground it covers, **`width`** is across, **`height`** is how far it rises.
  Three numbers with two degrees of freedom, so the last one edited decides the other: raise the
  angle and it rises more over the same ground; ask for a height and the ground it covers follows.
- **`facing`** is which way it falls. Steepness and direction were once one parameter, and asking
  for a 30 degree ramp that rises to the left got a 50 degree ramp tilted 30.

Editing the angle from 50 to 30 in the properties panel turns a 164.55-long ramp from 196.1 tall
with a 256-long, 126-thick box into 95.0 tall with a 190-long, 82-thick one, seated correctly at
both ends — measured in the running editor, not asserted from the formula.

Placement and the type dropdown both go through one constructor, so a ramp dropped in the 2D map,
placed in the 3D view, or switched from another type arrives with parameters and geometry that
agree.

### A ramp is a generated model, and its collision is that model's faces

The ramp tool does not describe a shape the engine has a special case for. It **generates a
glTF** from the four numbers — one mesh, five faces (the surf face, the vertical back, the base and
the two triangular ends) — and stores it in `project.assets` as an ordinary `kind: 'model'` asset.
`shared/ramp-model.js` owns that, and `ensureRampModel` gives the object its mesh, `modelScale: 1`
(the mesh is authored in map units, so nothing needs converting) and `physics.shape = 'model'`.

From there a ramp is a model in every sense: it is drawn by `addModel`, placed by the same code
that places an imported `.bbmodel`, lit like a model, and it shows up in the model list. The only
thing that makes it a ramp is that it collides.

**Collision is read back out of the mesh** (`shared/model-geometry.js`). The model's triangles are
parsed, every node transform applied, scaled the way the renderer scales them, and wrapped in a
convex hull, so Rapier resolves contacts face by face — the surf face hands back its own normal
and the slide along it is the slide the player can see. This is not ramp-specific: any model with
`physics.shape = 'model'` collides as itself, which is what makes a ramp cut in Blockbench and one
built by the tool the same kind of object.

- Editing a number gives a new mesh. The asset id is derived from slope, run, rise and facing
  (`ramp_mesh_<width>x<height>x<depth>_<r|l>`), so equal ramps share one asset, a changed ramp gets
  a new one, and `syncRampModels` (called on every committed edit and on project load) prunes the
  meshes nothing references any more.
- A ramp opened from an older save is still `shape: 'wedge'`, and the old hull and mesh paths stay
  in place for it; the first edit or load upgrades it to a model. That legacy path is
  `wedgeCorners`/`WEDGE_INDICES`, which now come from the same `wedgePoints` the faces are built
  from, so even the old shape had one description.
- Textures: the generated material is plain white on purpose, and the image assigned to a ramp is
  applied to it as the base map, with UVs already in map units over 64 so a bigger ramp simply
  repeats more.

### Procedural surf ramps along paths

Select a whole path and press **Generate surf ramp along path**, or choose **Generate along
path** in an existing ramp's inspector. The path becomes a live shape source, not a movement
route for the ramp. The generator in [`shared/path-ramp.js`](./shared/path-ramp.js) sweeps a
solid cross-section along the shared sampled curve, including its world-space Z changes.

- **Single slope** is a wedge; **Double-sided ridge** has a surf face on each side, like a
  traditional surf ramp. `length` is the horizontal cross-slope run **per surf face**. A ridge's
  full base width is twice that run; `height = length * tan(slope)`. Path distance controls the
  longitudinal length; standalone `width` is not used while linked. `facing` flips a single slope.
- Binding stores `ramp: {pathId,profile,pathOrigin,...}`. The origin is the first waypoint when
  bound. Placement compensates for the sector floor so the base spine initially matches the
  path's absolute world Z, even above a raised floor. Later path edits stay in that original
  coordinate frame; moving, elevating or rotating the ramp applies a normal object transform to
  the generated shape. Rebinding resets the anchor and rotation. Curve/shape edits retain the
  object's placement offsets; ramp-shape edits reset model pitch and roll, as for wedges.
- Shared mitered cross-sections eliminate cracks and internal end faces. Open paths have two
  triangulated caps; closed paths weld their seam and have no caps. Normals are smoothed along
  each profile face but stay sharp across unrounded corners. UV distance follows the spine and
  tiles every 64 map units.
- Curved ramps use `physics: {body:'fixed',shape:'model',modelCollision:'trimesh',...}`.
  Rapier receives the actual indexed triangles, merges duplicate vertices and fixes internal
  contact edges. It does **not** fill bends or valleys with a convex hull. This mode is restricted
  to fixed model bodies; unreadable triangle geometry is an explicit error. Ordinary model
  collision retains its existing convex-hull behavior.
- Editing paths or ramp numbers regenerates content-addressed GLBs on normal commits, live
  drags, load, MCP edits and server saves. Unused generated models are pruned, but models referenced
  by other ramps, captured scenes or dormant campaign levels remain.
- **Bake generated mesh** removes the live dependency and changes the ramp to a static decoration
  with the same model and exact collision. Deleting its source path also bakes it. Scene capture
  and portable node export bake linked ramps so a project-local path ID cannot escape into a
  reusable object. Choosing **Standalone ramp** instead keeps the cross-section, extruded along
  the standalone width rather than the path.
- A ramp supports at most 4096 sampled segments. Duplicate positions are merged. Vertical-only
  segments, near-reversals and bends that fold the profile are rejected with an actionable error;
  reduce cross-slope run, soften the curve, simplify the path or reduce resolution. The editor
  rolls back invalid edits rather than keeping stale geometry.
- MCP/DeepSeek: `paths_set` accepts complete path definitions with the same settings;
  `ramp_generate` creates or rebinds a ramp (`pathId`, optional existing `id`, `profile`, `slope`,
  cross-slope `length`, `facing`, `name`). Both validate transactionally and regenerate assets.
  [`test/path-ramps.test.js`](./test/path-ramps.test.js) covers curve/cache consistency, watertight
  winding, profiles/closed loops, real Rapier surface rays and empty concavities, baking/export,
  MCP regeneration and folder-save/reopen.

### Editable ramp cross-sections

The same profile controls work on standalone and path-generated ramps. Legacy standalone ramps
with no profile settings retain their original mesh IDs and collision behavior. Edited profiles
use exact fixed triangle-mesh collision, including concave outlines; smoothing is not a collider
substitute.

- **Flat top width** adds a real horizontal plateau between the surf slopes (or behind the top
  of a single slope). It does not change the slope's run or rise.
- **Flat foot width** adds a horizontal landing at the base of each surf face. **Base thickness**
  extends the solid below the spine, so the landing has volume rather than a zero-thickness face.
  With a foot, the default thickness is 8 map units; an explicitly zero thickness is rejected.
- **Top edges** and **Slope to flat foot** independently choose sharp, beveled or rounded corners.
  Trim size is the distance cut back along **each adjacent edge**, not a circle radius. Rounded
  corners use quadratic fillets tangent to their neighbouring planes; toes are concave fillets
  joining the slope to the flat landing. **Rounding subdivisions** (1–16, default 6) changes real
  faces and collision density. Rounded joins share normals; bevel creases stay hard. The
  slope/run/height parameters describe the untrimmed control cage; trimming a peak can lower
  its final mesh height.
- **Vertex / face editing** shows the solid cross-section and its control cage in X/Z map units.
  Drag a control vertex or enter its precise coordinates. Select or drag an edge to offset its
  entire longitudinal face strip in its outward-normal direction. **Split face / insert vertex**
  adds a midpoint control vertex; **Remove vertex** joins the adjacent edges. Each vertex can be
  sharp, beveled or rounded independently. Shift snaps drag deltas to 8 units; Escape or pointer
  cancellation restores the pre-drag shape. A drag previews locally and commits once on release,
  producing one undo entry. Numeric edits also commit atomically.
- Direct editing converts the preset to **Custom cross-section**; the scalar slope/run/top/foot
  controls are hidden because the vertices now define those dimensions. The profile dropdown
  returns to single/ridge presets; the custom vertices remain available for switching back.
  This is cross-section vertex and swept-face-strip editing, not arbitrary 3D mesh sculpting.
- The persisted `ramp` fields are `profile: 'single'|'ridge'|'custom'`, `topWidth`, `footWidth`,
  `baseThickness`, `edgeStyle`/`edgeSize`, `toeStyle`/`toeSize`, `roundSegments`, and custom
  `vertices: [{x,z,style?,size?}]`. Polygons close implicitly and accept either winding. Profiles
  support 3–32 control vertices and at most 256 generated vertices after rounding, with width and
  height at most 4096 map units. Self-intersections, touching non-adjacent edges, collapsed edges,
  overlapping trims and zero-area solids fail explicitly without replacing the previous mesh.
- Ear-clipped caps retain concavities and split boundary vertices. The complete sweep is limited
  to 65,536 triangles in addition to the 4096 path-segment budget; reduce either path density or
  cross-section rounding detail if their product exceeds the budget.
- MCP/DeepSeek: `ramp_generate` accepts all profile settings when creating/rebinding a path ramp.
  `ramp_set_profile` edits these settings on any existing ramp by `id` without changing placement
  or binding. All edits regenerate transactionally. Server saves also rebuild stale standalone
  profile meshes; standalone reusable scenes/nodes preserve editable vertices, while linked
  ramps bake on export as before.

The test does not compare formulas — it casts rays at the live physics world: at 10, 30, 50, 70
and 90 % of the run the collider answers within half a map unit of `surfRampSurface().heightAt(x)`
for a ramp facing each way, and a ray cast up from under the floor finds the floor and nothing
else. A second test parses the generated asset with the same loader the engine uses, checks the
mesh covers exactly the numbers it was given, and checks every triangle's normal points away from
the middle of the solid — an inside-out face is a face the player falls through.

Measured live after the change: the editor's 3D view and Play level both report `modelCount: 2`,
the ramps draw as their generated meshes in both, and the spawn slides down the 50° ramp to the
floor.

Walking the 30° return ramp climbs it: measured over 60 tics, x goes from 183.7 to −59.9 with y
staying at 150.0 and z following the surface from 11.6 to 151.6. A note that this ramp "drifts
sideways instead of climbing" was my own measurement rig passing degrees where the runtime works
in radians, and is withdrawn.

### Edge-snapping geometry cuts, stairs and tunnels

Choose **Cut / stairs / tunnel** in the map tool selector. The same operation and preview
work in both 2D and 3D:

- **Cut sector:** click two boundary points to divide one sector along a straight line.
  Cyan marks a snapped vertex; yellow marks an exact point on an edge. Endpoints must snap.
  The chord must cross only that sector, without following a boundary or crossing a hole.
- **Draw surface shape:** choose **Floor** or **Ceiling**, then click corners on the surface
  as when drawing a path. The first point locks the source sector and its plane; subsequent
  points never jump onto a neighbouring ledge, prop or a different-height floor. Ordinary
  corners use grid snapping, while the source sector's edges and vertices snap exactly.
  Cyan on the first corner marks closure: click it, or use **Close shape**, to create a
  closed outline. Concave outlines and outlines enclosing existing holes are supported.
  Alternatively, start and finish on the same boundary loop and choose **Finish boundary cut**
  to make a bent cut, including an outline attached to two points on a platform's boundary.
  **Enter** finishes this open boundary cut when both endpoints are snapped, or closes an
  interior outline otherwise. A boundary cut may touch the boundary only at its endpoints;
  outlines cannot cross themselves, a hole, or a different sector. Up to 128 corners are
  supported. In 3D, aim at the actual chosen floor/ceiling; show ceilings when cutting one.
  This partitions the whole sector column without changing heights or materials. The new
  region is selected immediately: change its **Floor height**, **Ceiling height**, **Floor
  material**, **Ceiling material** or light in the inspector, independently of the surrounding
  surface. Choose **Select / move** to manipulate its boundary vertices afterward.
- **Create stairs:** click the two ends of the stair width, then its destination. The depth
  runs perpendicular to the width edge, including diagonal edges. **Stair steps** accepts
  1–64 treads. The first snapped height and destination height supply the default start/end
  floors; numerical overrides are available. Tread `i` has floor
  `start + (end - start) * (i + 1) / steps`, so the last tread reaches the destination.
- **Carve tunnel:** click the width endpoints, then the opposite end of the passage. Set
  **Tunnel height** and optionally **End / tunnel floor**. Where a raised floor provides
  enough headroom, the passage lowers its floor and retains the platform above as a solid
  3D-floor slab. Open approaches retain their existing high ceilings rather than acquiring
  artificial roofs; ceilings below the requested headroom are raised to fit.
  Insufficient headroom or an intersecting existing solid slab fails without changing the map.

The rectangular stair/tunnel footprint is clipped to existing mapped sectors; it does not
create a new room outside them. In 2D, the straight-cut/stair/tunnel shared floor edge prefers
its higher ledge; freeform shape cuts instead snap only to their locked source surface. In 3D,
visible floor, ceiling and solid-platform edges snap within 12 screen pixels; hidden ceilings
and geometry behind the visible surface are excluded. White marks ordinary grid snapping.
The red wire preview shows tread heights or the tunnel volume before committing.
**Backspace/Delete** removes a pending point; **Escape**, a right-click, or **Cancel cut**
cancels. Right-drag navigation and toolbar adjustments preserve pending points. A completed
operation is one undo entry. Document/level replacement, history restoration and other project
edits clear stale points.

These are real sector edits, not overlapping entity boxes. Shared linedefs are split and welded,
including partial ledge attachments, holes and intersections with neighbouring sectors. Source
materials, light, tags and linedef metadata are retained; sidedef texture offsets follow split
wall lengths. Edited stair/tunnel portals are opened while unrelated blocking walls remain.
Tunnel carving also preserves the world heights of objects on the retained platform.
The outside retains its source sector ID; when a source is completely replaced, its first child
retains that ID. Sector tags are copied, but explicit sector-ID visual actions are **not**
automatically expanded to every child: select the intended new sectors when authoring those actions.
This tool edits sector geometry, not model meshes or arbitrary free-form solids.

MCP/DeepSeek uses `geometry_cut` with `mode: 'cut'|'shape'|'stairs'|'tunnel'`.
Shape mode takes `sectorId`, `points: [{x,y,z?}]` (2–128 points), and optional `closed`
(default `true`, requiring at least 3 points; `false` makes a bent boundary cut). Other modes take
`a`/`b: {x,y,z?}`, and `end: {x,y,z?}` for stairs/tunnels. Optional brush fields are
`steps` (1–64), `startHeight`, `endHeight`, and `clearance` (8–4096). MCP coordinates
are exact authored coordinates; clients may use the shared snapping helpers to select edges.
The operation validates its closed topology and project budgets before replacing the map.

### The 3D view: what is clickable, and where the camera starts

Two things made the 3D view feel broken on a large map.

**Nothing was clickable until an edit happened.** What the ray tests against is collected from the
scene graph (`collectSceneHandles`), and the scene fills in *after* the editor is built: sector
surfaces come with the renderer, objects as their models load. Collecting the pickable set once at
creation therefore captured an empty scene, so left-click and right-click both found nothing and
the inspector stayed on the layout. It is now re-collected on every pointerdown, so the set is
whatever is on screen at the moment of the click.

**The camera did not frame the room.** The old rule put it at `(centre − d, d, centre)` looking
along +x, where `d` was three quarters of the room's longest side: a side-on view from a height
equal to the room's size, which for a 24,000-unit room is 18,000 units away *and* pointed across it.
`fit()` now builds the room's box from its vertices, the floor/ceiling extremes and the objects,
places the camera on a three-quarter view direction, aims it at the centre, then projects the eight
corners and pulls in until the widest one just fits. It only ever pulls in: a corner measured behind
the camera reads as huge, and growing the distance on that is how the camera ended up arbitrarily
far away. `Frame the room in this view` does the same thing from the 3D right-click menu, and
opening a different project clears the saved camera pose so a big map's camera cannot strand a small
one.

### Levels are layouts, and switching one is not a deep copy

A campaign's levels are listed in the **Layouts** section of the project tree, marked with the one
being edited; clicking one switches to it. They are layouts in every sense — the map tab, the
objects bar, the 3D view and the inspector all follow the switch — and a project with a single map
keeps the plain "Layout 1" entry instead.

Switching **keeps the level you leave**. `selectGameLevel` writes the current map back into that
level's entry before loading the other one, so uncommitted work is kept in the project and coming
back returns it (verified: edit a pickup's X, switch away and back, the edit is still there).

Two things made it feel frozen:

- **Every level's map was deep-cloned on each switch.** `editGame` clones the whole game so the
  edited copy never aliases the undo snapshot, and on an imported campaign that is hundreds of
  megabytes: measured on a three-level, Lullaby-sized campaign, the clone alone was 1138 ms, the
  switch 1777 ms and validation 347 ms — before any drawing. `cloneForLevelSwitch` copies only the
  game container and the level objects, since `selectGameLevel` already clones the map data it
  stores; the old snapshot still shares nothing it can change.
- **The lists were unbounded.** An imported map has 4,600 objects and 13,220 sectors, and the
  Objects bar, the project tree, the sector list and the asset browser built a DOM node for every
  one of them — thousands of tiles, each image a data URI. They now draw a first page (600 objects,
  300 sectors, 300 asset tiles) and say how many more there are; everything remains selectable on
  the map or reachable through the filter and the project search.

### Playing a large level: the sector query was the frame

Playing Lullaby's MAP01 (55,365 walls, 13,220 sectors, 4,602 objects) ran at **1 fps** in
the studio. It looked like a rendering problem and was not one: a CPU profile put 50% in
`Physics.sync` and 43% in `containsPoint`.

Every object Rapier does not simulate asked for the sector under it on every frame, and the
renderer asked again for every object it drew. Each answer walks a sector's rings, so a
thousand still decorations paid for a thousand point-in-polygon tests per frame against
13,000 sectors. `entitySector` now remembers the answer per object and only re-tests when
the object moves, returning the sector object itself, so a rising floor still reports its
current height. `Physics.sync`, `settleGroundActors` and the sprite/model/panel/collider-box
loops all use it.

`teleport` and `rotate` also ran a full `sync` over every object, and a level's ACS moves
things every tic: 5% of the profile on its own, quadratic in the number of objects moved.
They now re-sync only the object they moved.

| | before | after |
| --- | --- | --- |
| MAP01 in Play | 1 fps | ~30 ms/frame (median 28 ms) |
| MAP01 in the 3D editor | — | ~90 ms/frame with the whole level in view |
| MAP02 in Play | 323 fps | 323 fps |

Two things to keep in mind when measuring this page: the VM's browser occasionally stalls
*rAF* for ~1 s at a time (a blank page does it too), so a mean frame time is meaningless —
take the median of 80 gaps; and running the 3D editor and the Play preview at the same time
means two renderers of the same level.

### Every gunshot stalled the frame: a trace walked the whole level

Firing the pistol in Lullaby's MAP01 froze the game for **200 ms per shot** — every other
frame while the trigger was held. A CPU profile put 28% of the whole session in
`geometryDistance`, the line-of-sight/bullet trace, because it tested **every wall in the
level** (55,365 segments) and, whenever the ray was not perfectly level, **every sector's
floor and ceiling** (13,220 planes). One trace measured 0.88 ms. A shot wakes the whole
level, so the burst of sight checks for distant ambush monsters was ~200 of those traces in
one frame.

`shared/trace-grid.js` now buckets walls and sectors into 128-unit cells, like Doom's
blockmap, and a trace walks only the cells the ray crosses, in distance order, stopping as
soon as the next cell is further away than the closest hit so far. A sector whose bounding
box would fill more than 64 cells is kept on a list every trace consults rather than being
copied across thousands of cells (41 sectors on MAP01, 48,590 cell entries for the rest).
The grid is derived from the wall array and cached against it, so a rebuilt level gets a new
one.

`canHearPlayer` also asked for the sector under the shot and under each object, once per
object per noise; the noise's sector is now worked out once per shot and each object's
comes from the same `entitySector` cache the renderer uses.

| frame gap while firing | before | after |
| --- | --- | --- |
| median | 29 ms | 27 ms |
| every pistol shot | **195–211 ms** | 40–48 ms |
| gaps over 45 ms in 220 frames | 14 (one per shot) | 1 |

The trace is not a heuristic: `test/trace-grid.test.js` compares it against the exhaustive
sweep on 4,800 random rays over a lattice of rooms (including a sector too large to file in
cells), and requires the two to agree exactly.

### A bullet mark goes where a bullet stopped

Bullet marks were painted on any blocking line the ray crossed, which put them on fences, grates
and shelves — the midtexture of a two-sided line — and inside doorways, so holes hung in the air
with no surface under them. A two-sided line is a hole with textures around it, not a wall: Doom's
bullets pass through its opening and only stop where it is closed. `decalTarget` now samples the
sector on each side of the line and paints only where the shot meets geometry:

- inside the opening (between the higher floor and the lower ceiling) → no mark, the ray continues
  to whatever is behind;
- above it → only if the side has an upper texture, and the mark is clipped to that part so it
  cannot overhang the opening;
- below it → the same, with the lower texture;
- one-sided line → unchanged, which is where a mark belongs.

The clip bounds come from the surface that was hit rather than the front sector's ceiling, so a
mark near a doorway edge is cropped where the wall ends instead of crossing into it.

### A surface animates because the mod says so, not because Doom does

Doom's built-in animations are lump ranges: `NUKAGE1`-`NUKAGE3`, `FWATER1`-`FWATER4`, and whatever
an `ANIMATED` lump adds, all at eight tics a frame. A PK3 replaces that with **ANIMDEFS**, and in
Lullaby it is not decoration — its waterfalls (`TFALL1 Range TFALL4`), its teal walls
(`TEALW1 Range TEALW4`) and its spinning stars (`PSTAR01 Range PSTAR12`) are three ANIMDEFS lines.
None of them were read, so every one of those surfaces sat frozen on its first frame, which is
exactly how it looked.

`shared/animdefs.js` reads the picture forms — `pic`/`tics` blocks, `X Range Y`, `tics` on either,
`optional`, and a single-picture entry — and reports the shader forms (`warp`, `warp2`, `fbm`,
`noise`, `stripe`) by name instead of faking them: those move texels over a still image and need a
shader, not a frame swap. `Switch` definitions are counted and skipped, because a switch is not an
animation.

Quoted frame names and braces adjacent to names are accepted. Repeated consecutive
pictures retain their authored durations rather than being deduplicated.

Two details decide whether the animation is visible at all:

- **`Range` covers every lump between the two names**, and it is expanded numerically
  (`PSTAR01 Range PSTAR12` is twelve frames) rather than trusted as two endpoints.
- **The frames have to be imported.** A map places `TEALW1` and nothing else, so `TEALW2`-`TEALW4`
  were never loaded; the importer now loads every frame an animation names, the same way it loads
  an actor's state frames. A texture declared as a *texture* but shipped under `flats/` (Lullaby's
  teal walls are) resolves in either namespace.

A clip steps at one rate, so per-frame `tics` are laid out as one tic per step with each frame
repeated for its own duration; equal durations keep the compact form. The renderer already swaps a
material's map per clip frame, and floors, ceilings and walls all draw through that cache.

`test/animdefs.test.js` covers the grammar and the budgets; the real-package test now requires
Lullaby's three animations to exist with the right timing (8 tics for the teal walls, 4 for the
waterfall and the stars) and every frame present.

### A mod's things need the mod's actor table

Importing Lullaby left **3,214 of MAP01's 4,602 things as grey boxes**: unnamed
`Doom thing 9800` placeholders with no artwork. The importer parsed the mod's DECORATE and
ZScript into an actor table, but the thing → entity mapping only consulted the classic Doom
numbers, so every editor number a mod defines for itself fell through.

The actor table is now read *before* the things are mapped, and a thing resolves its class
by editor number. What that buys:

- **A name and artwork.** The class's name, and the first frame of its sprite prefix.
- **A role.** Enemy, pickup or decoration from the class flags and the chain it descends
  from — so a monster defined as a child of `Monster` is an enemy with its real health, and
  a `replaces DoomImp` class gets the replacement's sprite where the original used to be.
- **No placeholders for nothing.** GZDoom's dynamic lights, sector actions and teleport
  destinations are marked invisible and draw nothing; they are no longer placed at all, and
  the import says how many were skipped. A placeholder per light was most of the grey.

Measured on the same import: TITLEMAP 69 → 0 placeholders (70 objects → 37), MAP01 3,214 →
10 (4,602 → 2,449 objects; objects with no artwork 2,777 → 15), MAP02 22 → 2, MAP03 1 → 0,
with every monster and lamp still in place. Play got slightly faster for it (median 32.5 →
28.4 ms) because the dropped markers were objects the renderer visited every frame.

Two things this depends on, both easy to miss: the actor table only knows GZDoom's engine
actors (dynamic lights, fog, sector actions) if a `gzdoom.pk3` is available under the
projects folder, which is why the importer is given `projectsDir`; and a package whose
levels are authored against a mod it does not ship still shows placeholders for the classes
that mod would have defined.

### Large maps: measured limits

The earlier note here was written from symptoms. Measuring a real imported level (Lullaby's MAP01
shape: 55,365 walls, 13,220 sectors, 4,602 objects, 685 rules, 1,676 assets, a 64 MB project file)
in the running engine changed the diagnosis:

- **The renderer is fine.** GPU objects stay flat at 205 geometries and 243 textures over
  thousands of frames, and the heap sawtooths (to ~850 MB, back to ~280 MB when a major
  collection runs) without growing, so the entity path does not leak. What was *not* fine was
  the per-frame work outside the draw: see "Playing a large level" above, where the same level
  went from 1 fps to ~30 ms/frame once the sector lookups were cached.
- **The editor now opens it in 2 s.** Fetch 1.27 s, validate 0.30 s, first render 0.21 s, framing
  0.03 s. The 3D view builds in ~3 s and then runs at 28-30 ms/frame (8.3 ms update, ~20 ms draw).
  Its draw calls are the object sprites, one each - 648 with part of the level in frame, 5,440 with
  the whole of it - while the world's own surfaces are batched into a handful of buffers.
- **The freeze was not memory.** Every rule card cloned one `<option>` per object into its Owner
  picker, and every rule starts collapsed: 685 rules × 4,603 objects = 3.15 million option nodes
  that were never visible. `renderEvents` never returned, so the whole editor stopped responding
  for minutes and the renderer was eventually killed. The picker now renders only the current
  owner and attaches the full list when the rule's settings are first opened (the same lazy rule
  the dialogs already followed), which is 0.18–0.31 s for all 685 cards.

**A whole campaign opens too.** The four-level Lullaby campaign that was reported as crashing a tab
(164 MB on disk, 70 MB as compact JSON, MAP01 alone 55,365 walls / 13,220 sectors / 4,602 objects)
now loads to a usable editor in **2.8 s** with a 191 MB heap, lists all four levels, and switches
between them without trouble: TITLEMAP → MAP01 takes 2.0 s, MAP01 → TITLEMAP 1.6 s. Repeated
switching does not accumulate — the heap sawtooths (516 → 686 → 323 MB as a major collection runs)
and peaks near 690 MB, or 940 MB with the 3D view open on MAP01, against a 4,192 MB limit. The 3D
view draws that level inside the campaign at 231,960 triangles and ~20 ms of draw time.

So neither the 64 MB level nor the 164 MB campaign is near a browser limit; the crash was the
picker. Chromium's heap limit in this webview is the same 4,192 MB a desktop Electron build gets, so
packaging the studio as an app would not raise it — what a desktop shell would buy is elsewhere (no
tab-kill for an unresponsive page, native file dialogs, no background throttling). The remaining
scale limit is arithmetic: the client holds every level of the project at once, so a campaign of
several MAP01-sized levels (≈250 MB of JSON) would approach the ceiling. That is the case for
loading one level at a time — fetch the active level on switch and keep the others on the server —
which is a change to how projects load and save, not to the editor's listing, and is worth doing
before campaigns that large arrive.

### Grouping objects

Objects can be selected together — Ctrl+click adds or removes one, in the map or in the Objects
bar — and then grouped from the right-click menu. A group is a **label on its members**: a name and
an id in `project.map.entityGroups`, and a `groupId` on each object. The members stay ordinary
objects that the renderer, the physics world and the event sheet know nothing about, which is what
keeps grouping from changing what the game does. It is one level deep: no nesting.

- A group needs **two** members. Grouping one object is a rename, and a group of one would put a
  header in the list that opens to a single row — so `pruneGroups` dissolves any group that drops
  below two, and an object whose group is gone loses its `groupId` rather than pointing nowhere.
- The Objects bar draws a group header with its members indented under it. Clicking the header
  selects the whole group; double-clicking renames it in place (a prompt would be a modal on the
  one thing a mapper does most while building, and it does not exist in every webview).
- `Ctrl+C` / `Ctrl+V` on a group copies it **as a group**: the copy keeps how its objects sit
  relative to each other, gets fresh ids and free names, and becomes its own group (`Group copy`)
  so editing the copy never edits the original. Copying a single member out of a group copies just
  that object, ungrouped.
- Removing one member is `leaveGroup`; ungrouping is `ungroup`. Both keep the objects and only drop
  the label.

`shared/entity-groups.js` holds all of it and is covered by seven tests; the editor only draws the
lists and calls it. `project.js` validates that every `groupId` names a real group, so a hand-edited
or imported project cannot carry a dangling group.

### Textures on a ramp, and copying an object

A ramp is a model, so an image dropped on one has to behave like an image dropped on a wall: it
becomes the ramp's surface. `applyEntitySprite` used to delete `modelAsset` — right for turning a
decoration into a sprite, wrong for a ramp, because it threw the mesh away and left a flat billboard
picture of a ramp where the ramp had been. Then `syncRampModels` put a model back on the next edit,
so whether the texture survived depended on the order the two ran: one ramp showed its texture and
the next one did not. Ramps now keep their mesh and the image is their texture.

The material is updated from the frame loop (`applyModelTexture`) rather than only when the model is
created, because a texture assigned to a ramp that is already on screen otherwise waits for a reload
that never comes — which is the same bug seen from the other side. The texture is applied once per
change, tracked by the asset id on the model entry, so the loop does not rebuild it every frame.

**Ctrl+C / Ctrl+V** on a selected object copies the whole object — properties, texture or model,
physics, ramp numbers, script variables — and pastes it where the pointer is: the map point in 2D,
the floor point under the cursor in 3D. The copy gets a new id and a name that is not taken, and the
player start is refused because a level has exactly one. `cloneEntityForPaste` in
`public/editor-drop.js` is the tested part; the key handler only decides when to call it, and it
stays out of the way while a field has focus or the game preview is running.

**Ctrl+Z**, **Ctrl+Shift+Z** (and **Ctrl+Y**) undo and redo, like **Delete** / **Backspace**
removing the selected object. They click the toolbar buttons rather than touching the history
themselves, so the history is still only changed in one place, and they do nothing while a field
has focus or the preview is open. The 3D view keeps its own Delete listener on its canvas, so the
layout handler steps aside while that view is showing. Walls, sectors and vertices have no safe
removal yet and are deliberately left alone.

### A body's centre is not its base

The physics world writes back where every solid body ended up (`entity.z`) and the renderer places
what it draws at that number, so the two can never disagree — unless the conversion is wrong.
`synchronise` converted a body's translation to a "bottom" by subtracting half the entity's
height, which is right for a box (whose body is its centre) and wrong for a wedge or a model
(whose translation already *is* their base). Ramps came back at exactly −height/2 — 98 units
underground for the 50° surf ramp — so the mesh sank into the floor during play while the **editor**
(which runs no physics) fell back to `floor + elevation` and drew it correctly, and the collider
never moved at all. That is the shape of the report "editor is right, the game is wrong, but its
collider is in the right place".

`baseAtOrigin` now names the shapes that stand on their own origin, and the regression test pins
both halves of it: a ramp on the floor reports 0, a ramp lifted 64 reports 64, and a box still
reports its bottom.

### An invisible enemy is still an enemy

Objects with no artwork are not drawn — Doom does the same for `TNT1` — but a monster among them
still runs its attack, so the player loses health to nothing they can see. An "Enemy" placed with
no sprite or model did exactly that in the surf test map: 100 → 70 → 34 → 25 with an empty room on
screen. The undrawn-object log entry was `info` next to the scenery; it is now a `warning` that
names the enemy, says the player is being hurt by something invisible, and offers the two fixes
(assign artwork, or delete it).

### The map's 3D view is the game's renderer, not a picture of it

The Layout 3D tab has no drawing code of its own: it calls `createPreview` from `render.js` — the
module the game runs — with `{ editor: true }`, and an object goes through the same `addEntity`,
the same collider box and the same per-frame placement that reads
`sectorIndex.at(x, y).floorHeight + elevation`. The two views differ in camera, lighting and what
they hide (the editor draws a placeholder for an object with no artwork, and no weapon), never in
shape or height. Anything that looks different there is a browser holding an old module; app code
is served `no-cache` for exactly that reason.

The **scene object editor's** 3D view is a different module (`scene-3d-view.js`) and places a node
at its `elevation` alone, while the game adds the sector floor under it. That is deliberate — a
scene is a template placed somewhere later, so its coordinates are scene space, not map space —
but it does mean an object in a raised sector sits lower there than it will in play.

### The sky's scale, speed and direction come from three numbers

A Doom sky is a strip that wraps around the view: `xscale = texw < 1024 ? 1024 / texw : 1`
(`SetupMatrices` in `hw_skydome.cpp`), so a 1024-wide sky covers the whole turn **once** and a
256-wide one wraps four times. Tiling every sky four times made Lullaby's 1024-wide nebula look
like a different, denser sky. Vertically the strip's bottom row belongs on the horizon — GZDoom
translates and stretches the dome to put it there — so the nebula ends where the ground begins
rather than crossing it.

Scrolling is `hw_sky1pos = fmod(mstime * skyspeed1, 1024) * (90 / 256)` degrees, and `mstime` is
in **tics**. Multiplying seconds by 1000 turned the roll 35 times too fast; the sign is negative
because the dome is rotated by `-180 + x_offset`, so the sky slides against the increasing angle.
Measured against a capture of GZDoom's own window, the nebula travels to the right; ours now does
the same at the same rate.

### A fade is a target and a clock, not a switch

`FadeTo(red, green, blue, amount, seconds)` names where the screen tint should get to and how
long it should take. Lullaby's title map fades to black, hands the view to a camera, ends its
script, and fades back in five seconds later from a second script — so the runtime keeps the
fade (`screenFade`, `screenFadeFrom`, `fadeClock`) and advances it every frame whatever the
script is doing. Dropping the opcode made that whole opening sequence one hard cut: the title,
scene and logo appeared instead of arriving.

### Lullaby's shower repeats, and the map says how

Each of the 33 falling stars owns a `Teleport` line (special 70) inside its own footprint and a
`TeleportDest2` whose tag matches the line's first argument, sitting 3700 units directly above
it. GZDoom teleports the star on the tic it reaches the floor, so it falls again: its own trace
shows a drop lasting about 120 tics, then the star back at the top. Teleport destinations are
therefore *not* among the markers the importer drops — they are kept as undrawn
`teleportDest` entities so `stepThingGravity` can resolve one, and a thing that lands within its
radius of a teleport line restarts at the destination.

### A picture's transparency decides how it is drawn

Doom textures carry two different kinds of transparency and they are not drawn the same way. A
silhouette — a sprite, a tree, Lullaby's mountain ridge — is *cut*: pixels below half alpha are
dropped, so the surface behind shows through the holes. A glow or a pane of glass is *blended*:
the whole surface is drawn with its own alpha, so the colour behind it mixes in. Testing a blended
texture away erases it completely, because no pixel in it reaches half alpha.

The renderer therefore classifies every wall texture once, when it is loaded, by sampling the
decoded image into a 64×64 canvas and counting partly transparent pixels. None at all is opaque,
a handful (anti-aliased edges) is a mask, more than one per cent is a blend. `masked` on a surface
then only means "this picture has holes"; the picture itself decides how they are made. Lullaby's
`GRADIENT` is 98% partial alpha and `DARK_MTA` has six such pixels in 262,144 — the first is a
blend, the second is a mask, and before the distinction existed both were cut away and the title
screen's mountain range was invisible.

Blended surfaces do not write depth. A glow that sits in front of a mountain is drawn after it,
and writing depth would erase the layers a second glow further out was meant to light.

### `dontdraw` is an automap flag in GZDoom, not a rendering one

GZDoom reads `dontdraw` into `ML_DONTDRAW`, and the only places `ML_DONTDRAW` is consulted are
`am_map.cpp` — the automap — and `Line_SetAutomapFlags`. The 3D view draws those lines like any
other. This matters for Lullaby: every one of the 78 lines carrying its mountain texture is
`dontdraw = true`, so skipping them, as "invisible" suggests, removes the entire mountain range
from the title map. An importer that honours the flag for rendering is wrong; only the automap
should.

### Things in the air fall, at the map's own gravity

`AActor::GetGravity` is `sv_gravity * sector.gravity * actor.gravity * 0.00125`, and with
`sv_gravity` at its default 800 an ordinary thing falls one map unit per tic squared.
`p_mobj.cpp` moves a thing by its current speed first and only then subtracts gravity
(`AddZ(Vel.Z)` before `FallAndSink`), so the first tic of a fall does not move at all.

Lullaby's title map is a shower of stars: 33 `Star` things dropped at elevations up to 3700, each
one carrying `gravity = 0.2` or `0.3` in its own UDMF block — a per-thing multiplier rather than a
sector property. `shared/actor-runtime.js` (`stepThingGravity`) reads it, and the tic-by-tic
heights match GZDoom's trace exactly: tic 35 is z=1481 with speed −7, tic 70 is z=1117 with speed
−14. `test/thing-gravity.test.js` pins those numbers.

A flag the importer fails to read is a thing that falls. GZDoom's own actors are written
lowercase — `default { +NOGRAVITY }`, `States { ... }` — and the section keywords used to be
matched case-sensitively, so every default in gzdoom.pk3 was dropped. The title map's
`SecurityCamera` therefore arrived without `NOGRAVITY` and dropped its 80 units of elevation on
the first second of play, which reads on screen as the whole scene sliding upwards. Both keywords
are matched case-insensitively now, and `test/actors.test.js` pins the lowercase form and two
flags written on one line.

Two rules keep it from interfering elsewhere. A thing whose actor cannot be resolved is left
alone, because guessing would drop every prop on a map whose DECORATE could not be read. And a
thing already at or below its floor is not corrected here — that is `settleGroundActors`, which
reports each correction it makes.

### Known issue: the walking jiggle, with the numbers

While walking, the view shakes by about 0.4 map units. The cause is measured, not guessed: a
grounded player is pressed down 0.5 m/s — 0.53 units a substep — while the character controller
holds the capsule at its own 0.32-unit gap, so every substep the press is answered by a push-back.
Over 90 frames of walking that is a 0.416-unit vertical range and 53 direction changes.

Four fixes were tried and each was measured, which is why the shipped build still presses:

| change | jitter (range / flips in 90 frames) | what broke |
| --- | --- | --- |
| none (shipped: press 0.5, ground tolerance 4 units) | 0.416 / 53 | — |
| press 0.05 | ~0.01 / 2 | 16-unit ledge step and monster blocking tests fail |
| press 0.3 | 0.186 / 65 | monster blocking fails |
| press 0 + ground tolerance 0.5 units | 0.047 / 4 | ledge step, monster blocking and jump-settling tests fail |

The press is load-bearing for two behaviours that have nothing to do with it: stepping up a
ledge, and sliding around an obstacle instead of sticking to it. Removing it therefore is not a
tuning change — those two need to be produced deliberately (a step-up probe and a slide probe of
their own) before the press can go. The ground test's tolerance is a separate latent problem: it
is 4 units, the same number as the controller's snap distance, so gravity stops as soon as a
surface is within 4 units and a player can rest in the air unless something presses them down.

**A tilted box drawn is a collider seen.** Objects with a collider and no artwork were not drawn
at all during play — the sprite path marks them `unrenderable` and nothing else took them — so the
ramps in the built map were invisible in the preview and the map read as an empty room the player
could not leave. `render.js` now draws a collider box for any such object, tinted by its sector's
light and tilted with the same `modelOrientation` the collider uses, so what is on screen is what
is being collided with.

**A platform that feeds a ramp has one height, and it is not its centre.** An earlier built map
put the platform's centre at the ramp's centre height, which left a 10-unit lip at the join: a
vertical step the controller cannot climb and the player walks into instead of down. The height
that lines up is the ramp's **top face at its high edge** — `centre + (thickness/2)·cos θ +
(width/2)·sin θ` — which `surfRampGeometry` returns as `topHeight`.

**A ramp is not something you can walk onto, so the test map starts on one.** Measuring the
platform layout in the running engine showed the player leaving the platform at the run speed and
flying over the whole ramp: at 320 units a second the surface drops at 320·tan50 = 381 units a
second, and nothing pulls them after it. That is Source behaving correctly, so the *map* had to
change. Three layouts were tried and measured, and only the third works:

| layout | what happened |
| --- | --- |
| platform + ramp either side | the player runs off the platform and flies over both ramps |
| V: two ramps meeting at their low edges | the groove at the bottom is narrower than the capsule, so the player jams in it part-way down |
| ridge: two ramps meeting at their high edges | a crack between two tilted boxes; a player strafing sideways drops through it to the floor |
| **parallel ramps with floor between** | slides down either, lands, runs on — **zero penetration on every input combination** |

`surfRampSurface` turns a ramp back into its top face — `lowEdgeX`, `highEdgeX`, `heightAt(x)` —
so the map, and any test that drops something onto a ramp, reads the same numbers instead of
repeating the trigonometry. Two placement bugs came from duplicating it: a ramp's run and its
width are different numbers once it is tilted, and the top face does not pass through the origin
at the low edge but `thickness·cos θ` above the floor. Both put the spawn *inside* or *beside* the
ramp, which is what "I fell through the ramp" looks like.

`addSurfRamp` takes a `lift`, which raises a whole ramp and so puts its low edge in the air — the
same thing the Momentum mapping guide does by cutting a ramp's lower edge above its bottom corner.
That is what a ramp to *launch* off needs; nothing in the built map uses it yet.

The measured result of a slide down a 50° ramp with `sv_airaccelerate` at 100: **63 → 139
units a second over 16 tics**, never touching ground. On a 30° ramp the player is grounded and
friction holds them still instead. On the map the scriptlet builds, a run down its ramp reaches
the 320 unit cap with `grounded` false throughout.

**Two actions, not one.** "Add to project" installs only the rules, into whatever map is open.
"Build a new empty surf map" replaces the whole project with a valid new one — one room, a
256-unit ceiling, a player start and two ramps facing each other — because adding ramps to an
imported WAD means two ramps jammed against a wall, and a map for surfing is small and empty.
A scriptlet can offer that second action by defining `build(project)`; the panel generates the
button from it, so it needs no UI work either. The build replaces rather than merges, because an
imported project's actors, assets and events all describe a map that is about to disappear and
validation rejects events pointing at nothing.

### Playing GZDoom yourself

`./GZDoom.sh` runs Doom 2 in the GZDoom that `npm run gzdoom:fetch` installed, as a normal game:
your own config, saves, mouse look and sound, with whatever you pass passed through.

```
./GZDoom.sh                          # Doom 2, from the title screen
./GZDoom.sh -warp 7 -skill 4         # MAP07 on nightmare
./GZDoom.sh -file ~/mods/foo.pk3     # with a mod
GZDOOM=/usr/bin/gzdoom ./GZDoom.sh   # a different binary
```

`./Lullaby.sh` is the same launcher with Danlex's **Lullaby** already loaded, because that is the
map this engine is measured against and the one that needs the most care to run anywhere else:

```
./Lullaby.sh                         # title map, then the menu
./Lullaby.sh -warp 1                 # straight into MAP01
./Lullaby.sh -warp 2 -skill 4        # MAP02 on nightmare
```

Lullaby is not a standalone game: it is a **Doom 2** mapset that ships as a PK3 and needs GZDoom
to read its UDMF maps (`Lullaby.TXT`: "Advanced engine needed: GZDoom", "Game: Doom 2", "May Not
Run With: Old versions of GZDoom", tested on 4.3.3 / 4.5.0 / 4.10.0). So the script runs
`gzdoom -iwad Doom2.wad -file Lullaby.pk3` — the base game for the resources, the PK3 for the
maps and textures — and nothing else is needed. It warns instead of refusing if the binary looks
older than 4.x, falls back to Freedoom Phase 2 (and says so) when no Doom 2 IWAD is present, and
passes `GZDOOM_IWAD` / `GZDOOM_LULLABY` / `GZDOOM` through like `./GZDoom.sh` does.

It is deliberately the opposite of `npm run gzdoom:run`, which drives a scripted scenario with
the mouse turned off, its own throwaway config and a trace mod, so a run can be compared with
OpenDLE. When a behaviour is in doubt, this is the one to play in.

**GZDoom's default layout leaves the arrow keys unbound.** Its `defbinds.txt` binds W/A/S/D and
the mouse and nothing else, so Left, Right and Down do literally nothing - which reads as "I
can't strafe or walk backwards". `tools/gzdoom/controls.cfg` assigns them (arrows, `,` and `.`, Ctrl, Q/R, mouse wheel), and the
launcher loads it on **every** launch, so the layout is always the one it prints. `GZDOOM_KEEP_KEYS=1`
skips the file and leaves your binds alone.

Two wrong turns are worth not repeating. `defaultbind` refuses to bind a key whose command is
already on another key, and `+forward` is on W, so Up and Down were silently skipped. Loading the
file only when a gap was detected was worse: a config that already carries the automap's own
arrow binds (`UpArrow=+am_panup`) looks bound to any grep, so the conditional load did nothing on
exactly the configs that needed it.

The launcher also prints a control list before starting, because knowing the keys is half of
being able to play. `GZDOOM_QUIET=1` skips it.

### Comparing behaviour with GZDoom

Behaviour parity is measured against the real engine rather than by eye. `tools/gzdoom/`
installs the pinned GZDoom release locally (`npm run gzdoom:fetch`), records a per-tic trace
of a scenario in both engines, and diffs them:

```
npm run gzdoom:diff -- map01-idle
```

The GZDoom side is a ZScript `StaticEventHandler` (`tools/gzdoom/trace/`) registered from
MAPINFO that prints one `ODT <tic> <tag> cls=… x=… y=… …` line per tic for the player and any
watched actor, plus `ODT EVENT` lines for damage and death. OpenDLE's headless runtime prints
the same lines (`tools/gzdoom/opendle-trace.mjs`), so `compare.mjs` pairs them tic by tic and
names the first tic, field and pair of values that disagree.

OpenDLE stores Doom's map with y flipped and angles running the other way, so the tracer
normalises both on the way out; without that every tic "differs" and the diff says nothing.

Five GZDoom facts the harness depends on, all found the hard way and kept in comments:

* `+map` starts the map; `-warp` is numeric-only and `atoi("MAP01")` becomes MAP00, so the
  game never starts and the trace is silently empty (`src/d_main.cpp`).
* `+set use_mouse 0` is required: the window is on a real desktop, so the physical mouse
  steers the camera and an "idle" trace records the player walking away.
* `+set vid_lowerinbackground 0`, because an unfocused GZDoom deliberately waits between tics
  (`src/d_net.cpp`), which makes a spawned run crawl.
* The trace is read from `+logfile`, not stdout: piped stdout is block-buffered, so lines
  arrive in bursts and a working run looks hung. Reading the file also lets the runner stop
  the process the moment `ODT END` appears — 140 tics take about six seconds.
* A trace may observe the player but must not animate it. Writing `player.vel` wedged the
  engine against a wall; writing `player.angle` every tic hung it after a few seconds. Aim is
  set once at load, and movement has to be real input (a demo, see `Docs/gzdoom-parity.md`).

`Docs/gzdoom-parity.md` is the staged plan for the rest: spawned actors and combat, reading
GZDoom's own source for *why* a divergence exists, and making the diff part of the release
checklist.

### Player movement

Input is the one thing the harness cannot fake — a trace may observe the player but not drive
it — so a scenario names a **timeline** instead. `tools/gzdoom/make-demo.mjs` turns a timeline
into a GZDoom demo (`.lmp`), and `opendle-trace.mjs` replays the same timeline as key presses:

```
node tools/gzdoom/make-demo.mjs walk        # writes tools/gzdoom/demos/walk.lmp
npm run gzdoom:diff -- player-stop
```

`TIMELINES` holds the scenarios — hold forward, hold the run axis, strafe, turn, walk into a
wall, walk and let go — and a scenario file names one with `"demo": "walk"`. Adding a movement
case means adding a timeline, not recording anything by hand.

That measurement is what `shared/player-motion.js` is built on: Doom's thrust-and-friction model
with the constants the traces confirm, used by the key path and by the `movePlayer` actions of a
scripted project alike. The editable Engine input sheet asks for Doom's speeds (291.6 a second,
583.2 while running) rather than the 160 it used before, and `PLAYER_SPEED` in
`shared/player-motion.js` is where those numbers live. An **existing project keeps the values it
was imported with**, so a game imported before that change still walks at 160 until it is
re-imported or the Input sheet is edited.

`Docs/gzdoom-parity.md` lists the measured constants, what now matches GZDoom exactly (velocity
on 76 of 77 tics of a walk-and-stop, at most 1.3 map units of drift) and what does not (steps,
where Doom's player is briefly airborne and Rapier's stays grounded, and a couple of walls the
two engines disagree about). It also records the two things a trace cannot see and that were
only found by playing: momentum must be dropped when a wall stops the player *and not* on the
frames the character controller simply had no substep to run, and Doom's weapon and view bob is
part of what makes walking read as walking rather than gliding.

Doom thinks at 35 Hz while the display draws at its own rate, so a frame that runs no tic would
repeat the previous picture and the next tic would then jump the player a whole tic's distance —
clearest on a 144 Hz screen, and on stairs and lifts where the eye changes height in one step.
The renderer draws from `state.viewPose` (GZDoom's `R_InterpolateView`): the pose at the start of
the last player tic blended with the pose it produced by the fraction of the next tic already
elapsed. Only position and bob are blended — heading and pitch stay live, one-to-one with the
mouse — and a move of more than 64 units in a frame is a teleport, which snaps instead of sliding.
The pose is derived every frame, so it is in the save format's `omitted` list, and
`state.player` is untouched: it is still what gameplay and the GZDoom comparison read per tic.

The same harness measures **animation**, which is how the classic actor table stopped being a
guess. `npm run gzdoom:measure` summons each classic monster, reads back its state table
(`State.Frame` and `State.Tics` per label, walked through `NextState`) and writes
`shared/vanilla-animations.js`; `shared/actors.js` builds the state machines from it and
`shared/sprite-animation.js` builds the sprite clips from it. `npm run gzdoom:animation --
--all` re-checks the two against the measurement and reports nothing when they agree.

Three details are worth knowing before touching that data:

* A state table is **not one chain**. Each label's block ends by jumping back (`Loop`) or to
  another label (`Goto See`), so walking `NextState` from Spawn yields the Spawn block only.
  Each label is walked separately, and the walk stops as soon as the chain stops advancing by
  exactly one state — a rule that also survives the Arachnotron, whose See loop jumps backwards
  inside its own block.
* `Tics 0` is Doom's "no delay". GZDoom advances out of it immediately, OpenDLE's runtime spends
  one tic, and a comparison treats both as one tic.
* A clip has one duration for all its frames, so a repeated pose (`AABB`) collapses into one
  frame of double duration when building a clip. The state machine keeps every state, because
  those carry separate actions — Doom's zombie walks through eight states, not four.
* The look action belongs on **every** Spawn frame, the way Doom writes it (`POSS AB 10 A_Look`
  is two states, each looking). With it on the last frame only, a monster was blind for a whole
  extra frame: the actor trace showed GZDoom's Zombieman noticing the player at tic 6 while
  ours was still waiting out its Spawn.

### Hexen-format binary maps

GZDoom decides a binary map's layout by its `BEHAVIOR` lump: a map with scripts is
Hexen format, where a linedef is a 16 byte record (two vertices, flags, a one byte
special, five argument bytes and two sider numbers) and a thing is 20 bytes (tag, x,
y, z, angle, type, flags, special, five args). `shared/wad.js` reads that layout the
same way GZDoom does (the record sizes alone are ambiguous — 112 bytes is 8 Doom or 7
Hexen lines — so the BEHAVIOR lump decides, and a map without it is read as classic
Doom format), and feeds it through the same code path as UDMF: the Hexen special number,
its arguments and its activation type reach the runtime's special table
(`shared/line-specials.js`), so doors, lifts, platforms and script calls behave as the
map defines them rather than being translated into invented rules.

The three bits at `0x1c00` of the flags word are Hexen's activation index, which
GZDoom expands to `1 << index`: cross, use, monster-cross, impact, push,
projectile-cross, use-through and any-cross. Those map onto the engine's `cross`,
`use` and `shoot` triggers. Thing flags keep Hexen's meaning rather than Doom's: bit
`0x10` is **dormant** (a thing scripts must activate) instead of "not in single
player", and single/coop/deathmatch presence lives in `0x100`/`0x200`/`0x400`. Things
keep their tag (`tid`), their spawn height and their skill mask, which Hexen stores in
the same three low bits Doom uses. Sector records are the classic 26 byte layout in
both binary formats; sector arguments are not part of it, so scripts read them through
ACS as they do in GZDoom.

### What refused a real GZDoom PK3, and what no longer does

Importing `Lullaby.pk3` (a 7.5 MB ZDoom project with a 44,000-vertex MAP01) failed at four
different places in a row. Each was a real rule that did not match what maps and mods actually
contain, and each stopped the whole import rather than degrading:

1. **`scalex_mid = -1.0`.** GZDoom scales a texture by a factor and a **negative** factor mirrors
   it; Lullaby has 83 sides that use one. Texture scale was validated on the signed value against
   `0.05…16`, so the first mirrored side rejected the map. The range is now checked on the
   magnitude with the sign kept — the UV helpers already divide by `size * scale`, so a negative
   scale mirrors exactly as it should — and 0 reads as "not set" the way some editors write it.
2. **`TEXTURES/STAR2` "includes itself through its patches".** The file is a definition that
   builds a texture called STAR2 out of a graphic called STAR2. Patches were resolved by looking
   up the composed texture of that name first, so the definition composed itself. The graphic a
   definition shares a name with is now kept reachable under its own key and patches prefer it,
   which is what the name always meant.
3. **"Token budget exceeded" at 7.4 MB of TEXTMAP.** The parser had a flat 2,000,000-token cap;
   that map is 17 MB and 4.2 million tokens. A token is at least one character, so the budget is
   now the text length — it still catches a parser loop, and the 64 MiB TEXTMAP cap is what bounds
   the work.
4. **`sideback` past 65,536.** Sidedef references were validated against the default 16-bit
   ceiling; this map has far more sidedefs than that. Index ranges now follow the block budgets in
   `shared/limits.js`.

After those, both import paths — the local library and a direct upload — produce the map: 44,140
vertices, 55,365 walls, 13,220 sectors, 4,602 objects and 1,676 assets in about 25 seconds, with
308 warnings that name what was not interpreted. A second, unrelated 40 MB PK3 (`Furdoom`) imports
its map through the same path.

### What the importer reads from a package

A package is read for the resources a map needs, and the list of what counts has
grown past the original assumptions:

- **Actor includes are resolved.** The classic layout is a small root `DECORATE` plus
  `#include "monsters.txt"` in a subfolder. Includes resolve relative to the including
  file first, then from the archive root, then by a unique path suffix, with a depth
  limit and cycle detection; anything unresolved is reported by name. Before this only
  the root file was parsed, so every included monster and weapon silently vanished and
  its placed things fell back to vanilla artwork.
- **Script and definition files are kept at any size.** A 1.2 MiB `.zs` or `.dec` used
  to be filtered out before it was ever read, because the resource filter only kept
  small files plus `*.txt`.
- **A monster fires the missile it declares.** The native attack actions (`A_TroopAttack`,
  `A_HeadAttack`, `A_BruisAttack`, `A_BspiAttack`, `A_SkelMissile`, `A_FatAttack*`,
  `A_CyberAttack`) used to spawn a hardcoded class name, so a mod that renamed its
  projectile gave that monster an attack that spawned nothing. The actor's own
  `Projectile` declaration wins when it resolves, and the built-in name remains the
  fallback for a mod that only overrides the monster's states.
- **A PAL-less WAD imports what it can.** Nearly every mod-only PWAD ships no PLAYPAL
  and expects a base IWAD. The geometry, actors, sounds and any PNG resources import,
  and the palette-indexed artwork that cannot be expanded is named in the warnings
  instead of refusing the file.
- **`replaces` takes over the editor number.** An actor that replaces another one
  inherits its editor number when it declares none, and the runtime's doomed-number
  index prefers the replacement, so thing 3004 spawns it.
- **TEXTURES text definitions are composed.** `Texture`, `WallTexture`, `FlatTexture`,
  `SpriteTexture` and `Graphic` blocks build an image out of patches, which is how a mod
  adds a wall or flat that exists in no TEXTURE1 table; the composition is lazy, so only
  the textures a map actually uses pay for their patches, and a definition that includes
  itself through its patches is reported instead of recursing.
- **Archive kinds and layouts**: `.pk3`, `.ipk3`, `.pk7`, `.pke` and `.pkz` are all
  zip containers and all accepted; WADs inside the archive are read whether they sit at
  the root or in a subfolder such as `wads/`; and a folder made only of `flats/`,
  `sounds/`, `patches/`, `fonts/` or `models/` counts as a resource package instead of
  being ignored.

### PK3/IPK3 archives and unpacked resource packages

`.pk3` is GZDoom's **ZIP-based resource/mod container**, not a replacement game
engine or a different WAD map format. It can contain images, nested map WADs,
audio and gameplay definitions. `.pk7` uses 7z and is not supported here; `.k3`
is not the usual GZDoom package extension.

`.ipk3` uses the same archive format for standalone games. It is discovered and
imported directly, without running the bundled executable. A standalone game
does not acquire an unrelated Doom II campaign just because its map filename
is `map01.wad`; only explicitly referenced base destinations are added. Its base
selector defaults to **None**, rather than silently applying the installed
Freedoom IWAD; users can still choose an additional base explicitly.
The supplied `GZPT/GZPT.ipk3` imports both TITLEMAP and PT01, and
`intoOblivion/gameData.ipk3` imports its single packaged map. Both were verified
without an external base. These successful native imports do not imply complete
conversion of their ACS/ZScript/custom actors; compatibility warnings remain.

- **Import PK3 / IPK3** uploads an archive. **Local package library** discovers `.pk3`/`.ipk3`
  archives and unpacked package folders under `Projects/`, including nested
  distribution folders. Nothing is extracted or executed. Archive reading uses
  `yauzl`; PK3 CRC validation requires Node **22.2+** (Node 24 is recommended).
- The default **Import game** workflow asks for only the **Mod** and **Base
  game**. It reads GAMEINFO/MAPINFO metadata (including bounded includes),
  displays the declared title/base requirement and selects the first declared
  episode/start map automatically. Without an entry declaration it uses a
  declared map or conventional gameplay entry, avoiding title/ending/test maps
  when possible. Missing declared entries are explicit dependency errors.
  A matching available base filename is selected automatically; when a mod
  declares a base that is absent, select/provide the required IWAD rather than
  silently substituting Freedoom. Resource-only mods use the chosen base's
  MAP01/E1M1 entry. Referenced assets are resolved without manual image selection.
  **Current result is the imported entry level**, not a complete multi-level
  game conversion: scripting, custom HUD behavior and level progression remain
  runtime work. Metadata discovery is not full MAPINFO execution.
- **Advanced: choose a level or extract images** contains the previous manual
  map selection/category/search/image-batch controls. Compatibility diagnostics
  remain available in a separate collapsed details section.
- Choose **Add selected images to current project**, optionally filter by path,
  and select **1–64** resources per batch using Ctrl/Shift. Changing the filter
  clears selection. The importer recognizes `textures/`, `flats/`, `sprites/`,
  `graphics/`, `patches/` and `hires/`; it does not automatically apply brightmaps
  or engine-specific `filter/` overrides. Imported images remain assignable,
  editable project assets. **Image category** can override the namespace for a
  batch, for example to use a sprite as a weapon overlay or texture as a sky.
  Duplicate batches in the same category are reported rather than added twice.
- PNGs retain alpha and signed GZDoom `grAb` offsets. Legacy Doom patches and
  4096-byte raw flats need a **Base IWAD / palette** selection unless the package
  supplies `PLAYPAL`. Actual file signatures distinguish PNGs from Doom patches,
  even when a patch has a `.png` extension. JPEG/WebP/DDS/TGA/PCX package images
  currently report an explicit unsupported-format error; normalize these through
  the existing ordinary image importer instead.
- Map choices identify **Doom / UDMF / Hexen** format. Doom and UDMF geometry
  are enabled. Maps are read from `maps/*.wad`, including custom marker
  names. Map import replaces the scene with undo support. A chosen base IWAD,
  root-level resource WADs and the selected map are layered in that order;
  direct package image resources override matching classic material/sprite/HUD
  names. Short image aliases use the last entry in package enumeration order
  with explicit replacement notes; full relative paths remain addressable.
  Archives retain entry order; unpacked directories use sorted traversal.
  GZDoom's complete texture-type/filter/load-order resolution is not reproduced yet.
  Missing base palettes report an error. Map and image imports do not silently
  save over the server project.
- Binary Hexen-format maps import natively (see "Hexen-format binary maps" below).
  ACS sources compiled into a map (`BEHAVIOR`), DECORATE/ZScript actor definitions
  and DEHACKED patches are compiled into native data and executed. ZScript beyond
  defaults/state blocks, GLDEFS/light definitions and other definition kinds are
  **not executed or translated**. Their presence is reported in import notes.
  MENUDEF and SBARINFO have the bounded partial translation described above;
  this does not execute ZScript or custom actors.
  Images imported from a mod do not automatically create its custom actors,
  scripted HUD or composite texture definitions. Sound/music/native model
  definitions are also outside this importer.
- Limits: 128 MiB archive/expanded input, 10,000 entries, bounded directory depth,
  2048×2048 images and 32 million decoded pixels per operation. Existing project
  limits still apply (3,000 assets; 6 MiB per image, 48 MiB combined image/model/font
  data, plus a separate 64 MiB embedded sound budget).
  Encrypted entries, unsupported ZIP compression, symlinks, traversal paths,
  case-insensitive duplicate paths, corrupt CRCs and malformed images fail
  explicitly. Package contents are never written to disk by import.

For the supplied examples, `Furdoom/furdoom_v0.1.1.pk3` contains **17 UDMF maps**
and custom actor/ACS/ZScript content; `ascentoftitan-1-1/` contains **12 UDMF maps**
and explicitly names Doom II as its base game. All **29 maps pass native geometry
import** using the supplied Freedoom II base assets. This checks import and
project validation, not visual or gameplay equivalence to Doom II/GZDoom.
`freedoom-0.13.0/` is a distribution of conventional IWADs, not a PK3.
Further native compatibility work is required for these games' actual scripts,
specials, custom actors and HUDs.

#### Native UDMF import

UDMF `TEXTMAP` is parsed as bounded declarative data, never JavaScript. The
parser supports comments, quoted strings/escapes, booleans, decimal/fractional/
exponent/hex numbers, global properties and named blocks. It rejects malformed
syntax, unsafe property names, non-finite numbers and excessive input. Repeated
properties use their last assignment, as found in the supplied maps.

- Fractional vertex/thing coordinates, floor/ceiling heights, texture names,
  light levels, sidedef offsets, player-blocking/unpegging flags and thing
  elevations become native editable map data. The first player-one start and
  single-player hard-skill thing selection are retained. Walls/floors feed the
  existing Three.js renderer and Rapier collider generation.
- Cross-use of WAD flats and composed wall textures, package texture/flat
  resources and relative image paths is supported. The package dialog selects
  the root `freedoom2.wad` base by default if present; this does not establish
  full Doom II or game-specific behavior compatibility.
- `project.importSource` stores `{format:"udmf",mapName,namespace,globals,blocks}`
  as a validated snapshot of all original UDMF scalar properties, including
  unknown blocks/fields, specials, arguments and custom actor identifiers.
  It survives save/export/reload. The object/vertex/wall/sector inspector exposes
  the corresponding original block as read-only provenance. Editing native
  geometry does not rewrite that original snapshot or execute its properties.
- Unsupported source properties are enumerated in import notes. Slopes,
  3D floors, surface panning/rotation/scaling and colored lighting are not
  implemented by this step; line specials and each map's ACS module do execute,
  and dialogue is imported as data but not played. Out-of-range light levels are explicitly reported and clamped
  to 0–255 for the current renderer, with originals preserved. Missing material
  resources still produce visible fallbacks with warnings.
- The UDMF parser accepts the known `doom`, `zdoom`, `zdoomtranslated`, `hexen`,
  `heretic` and `strife` namespace identifiers; it does not implement every
  namespace's gameplay semantics. Other namespaces fail explicitly. TEXTMAP is
  bounded to 16 MiB, provenance to 24 MiB; existing editor geometry limits apply.

Authenticated HTTP surfaces: `GET /api/packages`, `POST /api/packages/inspect`
with `{name}`, `POST /api/packages/upload/inspect` with a binary PK3,
`POST /api/import/local-package` with `{name,map?,paths?,base?}`, and
`POST /api/import/package?map=...&images=0,1&base=...` with a binary PK3.
Image indexes refer to the inspection response's `images` array; omit `map` for
image-only import. Results contain `{assets,warnings}` or `{project,warnings}`.
These filesystem imports are not exposed as DeepSeek/MCP project-editing tools;
subsequent editing uses the same validated asset/project tools as WAD imports.

The renderer prefers WebGPU and falls back to WebGL 2, reporting the actual
backend and initialization/
image errors. It has no BSP/PVS culling or production performance guarantee on
large maps. Texture painting, sprite animation, audio and HUD editors are future
work. “WYSIWYG for everything” remains a product direction.

## DeepSeek setup

Copy `.env.example` to `.env`, set `DEEPSEEK_API_KEY`, and restart the server.
The default model is `deepseek-chat`; set `DEEPSEEK_MODEL` to another provider
model supporting the Chat Completions function-calling interface if needed.

The API key is never served to the browser, stored in projects, or returned by
MCP. No key is needed for ordinary editing. Requests go to
`https://api.deepseek.com/chat/completions` only after the user confirms sending
the project and prompt. Provider charges and data-handling terms apply.

DeepSeek receives project geometry, asset metadata and the prompt, not base64
image/model sources or arbitrary files from this workspace. Existing sources
are restored by ID when it proposes a full-project replacement. Projects with
metadata exceeding 500,000 characters are explicitly rejected for AI requests;
use MCP's targeted tools for large maps. DeepSeek can
only call the project tools below; it cannot execute code, read arbitrary files,
or run a shell. Responses are bounded to eight provider rounds with a shared
90-second deadline. Failed requests do not apply partial drafts. This is a
single-request assistant, not a persistent conversation or a general autonomous
agent. Real provider calls require your key and have not been verified by the
offline tests.

## MCP integration

Endpoint: `http://127.0.0.1:3000/mcp`, using stateless Streamable HTTP POST.
The server prints a random local bearer token on startup. For a stable token,
set `OPENDLE_TOKEN` to a long random secret in `.env`. Treat it like a credential.

Configure a Streamable HTTP-capable MCP host with:

```json
{
  "servers": {
    "opendle": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer <your-local-OPENDLE_TOKEN>"
      }
    }
  }
}
```

The example uses VS Code's MCP configuration shape; other hosts may use
`mcpServers` or a different header configuration. Keep actual credentials out of
version-controlled configuration.

| Tool | Purpose |
| --- | --- |
| `project_get` | Read the whole active project and revision |
| `project_set_title` | Rename the project |
| `project_replace` | Validate and replace the whole project |
| `map_add_room` | Add a rectangular closed room |
| `map_add_entity` | Place an object or move the single player start |
| `map_update_wall` | Edit wall color, height and collision |
| `sector_update` | Edit sector heights, surface image IDs, light, sky and optional native/custom door or elevator overrides |
| `entity_set_visual` | Assign sprite/model, scale, elevation, animation or point light |
| `entity_set_physics` | Configure an object's Rapier primitive rigid body or sensor |
| `environment_set_visuals` | Choose sky projection/image and weapon overlay |
| `events_add_rule` | Add a scene/object rule with optional `ownerId`, extra AND `conditions` and `$self` targets |

Resource: `opendle://project`, an `application/json` project/revision snapshot.
The same tool operations power DeepSeek. DeepSeek uses an approval-only draft;
**external MCP calls deliberately edit and persist the server project directly**.
Use trusted MCP clients. Click **Reload server** to see their changes. Saving
stale browser edits returns a conflict rather than overwriting newer changes.
There is no remote hosting, OAuth, multi-user access or browser push-sync in this
milestone. Do not expose this development server to a network or reverse proxy.

For example, an `events_add_rule` call can attach a proximity + E-key event:

```json
{
  "ownerId": "pickup",
  "condition": { "type": "nearEntity", "entityId": "$self", "distance": 40 },
  "conditions": [{ "type": "keyPressed", "key": "KeyE" }],
  "actions": [{ "type": "removeEntity", "entityId": "$self" }],
  "once": true
}
```

Use an existing non-player entity's ID as `ownerId`. Omit it for a scene rule.

### The Agent window

**Menu → Agent** opens a chat that works on the open document. It is created when
opened and destroyed when closed: the transcript, the server-side conversation and
any in-flight request go with it, and a closed conversation answers HTTP 404.

- `POST /api/agent` opens a conversation (at most four at once) and returns the
  DeepSeek model, the MCP endpoint, and the tool names it shares with Copilot.
- `POST /api/agent/<id>` runs one turn. A document small enough to send travels
  with the message, so unsaved edits are what the chat sees; a campaign too large
  to send falls back to the saved project and then requires a current `revision`
  (409 otherwise). The reply carries the edited project, which the studio applies
  as one undoable change — the server never saves it.
- `DELETE /api/agent/<id>` destroys the conversation.

The window is the **only** AI surface: the sidebar "DeepSeek assistant" draft panel was
removed with its `/api/ai` UI wiring, so there is one place to ask and one place to see
the result. Its `−` button minimises the window to a pill in the corner that reports
`Agent`, `Agent working…` or `Agent finished`; the conversation, a running turn and the
pending `Keep`/`Undo` stay alive while minimised, and the menu entry minimises an open
window rather than discarding it. `POST /api/ai` still exists for API clients that want
the older single reviewed draft (`server/deepseek.js`), but nothing in the studio calls it.

A turn uses the same `applyTool` operations as MCP, including a shared system prompt
(`assistantSystemPrompt`), so the two paths cannot describe the engine differently. `server/agent.js` holds the loop: one provider
deadline, a ten-round tool limit, and a tool failure returned to the model instead
of ending the turn.

### 2D levels

`shared/level-view.js` is the manual's 2D layout in this engine's terms: the Environment tab's
**Play in** chooses first person (the default), **top-down 2D** or **side-on 2D**, and the latter
two create one camera object plus the start rule that switches to it. The camera is orthogonal
(`cameraProjection: 'orthogonal'`, `cameraSize`) and follows the player without copying their
angle, so a top-down level does not spin when they turn. Choosing first person removes both again:
the view is a setting, not a pile of cameras. The preset is found by id, so an author's own camera
is never confused with it.

This is a view, not a second renderer: the map's geometry still gives the depth and the objects are
sprites, planes and models.

**Layers** carry how they are drawn — `parallaxX`/`parallaxY` (0-4), `elevation`, `opacity` and
`ui` — edited in the World layers panel and validated in `shared/project.js`. `layerTransform` in
`shared/world-tools.js` is the single piece of arithmetic: parallax 1 carries a member with the
world, 0 pins it while the camera moves, and the drawn position is the authored position plus
`(1 - parallax) × camera position` — a member of a parallax-0 layer carries the camera's whole
travel, because an object appears at `world - camera` and only its `world` can hold the rest of the
motion. The sign is not cosmetic: with `-(1 - parallax)` a half-parallax backdrop appears to move
half again *faster* than the world and rushes past the foreground. `npm run automation:layers`
measures it from the drawn positions of two objects as the camera is moved twice.
`public/render.js` applies it to sprites and models, caching only the decision per layer and
working the offset out each frame; a project whose layers are all at their defaults skips the work
entirely. A layer marked **As interface** places its members relative to the camera instead, so a
2D scene can be laid over the 3D view as UI — its `elevation` picks how far in front of the camera
it sits, and its sprites are drawn with the depth test off so a wall cannot cut a hole in it.
Opacity multiplies: a sprite on a faded layer gets its own copy of the shared material rather than
fading every sprite that uses it. `scrollX`/`scrollY` nudge a layer, `scale` zooms it about the
level's origin (positions scale with it, so the arrangement survives), and `blend` is one of
normal/add/multiply/screen. A brush level's own geometry goes through the transform too: a brush
carries a `layerId`, `batchBrushes` keys a batch by material *and* layer, and the editor and the
play renderer each keep one group per layer and move it — the objects and the level they stand on
never drift apart. An imported `.map` level's walls and sectors are merged into shared static buffers
with no per-layer source, which is the one thing left in
[construct-parity.md](./Docs/construct-parity.md).

### Expressions and predicates

The expression language follows Construct's manual, because the event sheet does: `shared/expressions.js`
carries its maths (`angle`, `anglediff`, `anglelerp`, `anglerotate`, `unlerp`, `qarp`, `cosp`,
`cubic`, `distance3d`, `ln`, `log10`, `roundtodp`, `getbit`/`setbit`/`togglebit`), its values
(`choose`, `chooseindex`, `float`, `int`) and its text (`findci`, `findcase`, `tokencount`,
`tokenat`, `zeropad`, `stringsub`, `urlencode`, `urldecode`, and the `regex*` family). Two
deliberate differences are documented in the source: trigonometry stays in radians, and the
original `find` stays case-sensitive (`findci` is the insensitive one), because changing either
would silently change what existing projects compute. A regular expression written as a literal
is validated when the rule is edited, not on the frame it first runs.

Stored values come in the three shapes the manual has: project `variables` (one value), project
`arrays` (`shared/arrays.js`, a grid indexed by row and column) and project `dictionaries`
(`shared/dictionaries.js`, named keys holding a number or text each). All three are authored in the
Environment tab, read from expressions (`array(...)`, `dictionary(...)`) and written by actions,
validated in `shared/project.js`, and carried by a save — the arrays and dictionaries reset on Play
and their running copies live on the runtime state.

JSON is read, never authored: `shared/json.js` parses a document once per distinct string (a bounded
cache, so a rule that reads a field every frame is not re-parsing) and answers `jsonget`, `jsonhas`,
`jsoncount` and `jsonkeys` at a dotted path — an empty path is the whole document, and a number, a
text and a boolean come back as themselves while `null`, an object and a missing path all read `""`.

The System object's general predicates are conditions like any other: `evaluateExpression`,
`betweenValues`, `betweenAngles`, `clockwiseFrom`, `withinAngle`, `valueIsType`, `testRegex` and
`timeCompare`, plus the `subtractVariable` action that completes set/add/subtract.

The event sheet marks what a row does while the game runs, the way the manual's sheet does: a red
`⟲` on an inverted condition, a green `▶` on a trigger (a condition that fires on the frame it
becomes true rather than holding), a green `↻` on a row that repeats (per instance, or on a
timer), and the `- or -` divider between the conditions of an OR block.

Loops and Else are in: `repeat`, `forLoop`, `repeatWhile` and `stopLoop` repeat a rule with its
sub-events, `LoopIndex()`/`LoopIndex("i")` report the counter, and `elseEvent` runs when the rule
above it in the same chain did not. Repetition lives in `visit` rather than in the condition
matcher, because a loop repeats the sub-events too: the runner publishes a plan when it meets the
loop condition — only it can resolve the rule's own expressions — and `visit` runs the remaining
iterations from that plan. The full state of the manual against this engine, with the order the
rest should be built in, is tracked in [construct-parity.md](./Docs/construct-parity.md).

The structural half of the sheet is in too: **functions** (`project.functions`, the `callFunction`
action, `setReturnValue`, `parameter("name")`, and a returning function called from inside an
expression as `Functions.Name(...)`), **event sheet includes** (`event.includes`, where an include
row runs another sheet's rules in place and a cycle is refused while editing), **`wait`** and **`waitForSignal`** (they park
the rest of their action list on `state.waits` and the phase that owns the rule resumes it as a
condition-less rule with the same owner and picks — after the delay, or when the named signal
arrives), the in-sheet **event variables** box with
constants, ordered `For each` and the rest of the picking model, per-group and per-comment colours,
and BBCode in comments. What a 2D layout engine would add — HTML elements, memory management and
save slots — is out of scope, and the remaining gaps are listed in the tracker.

The event sheet's keyboard layer (`public/event-sheet-keys.js`) is the manual's: `Up`/`Down` walk
the rows, `Left` returns to the selected rule and `Right` steps into its conditions,
`Ctrl+Left`/`Ctrl+Right` indent and de-indent it, and the editing keys are `C` add condition,
`A` add action, `S` sub-event, `E` event, `G` group, `Q` comment, `D` disable, `I` invert,
`Y` toggle OR, `X` Else, `Enter` edit, `Delete` delete. `F2` bookmarks the selected rule (with
`Ctrl+F2`/`Shift+F2` for the next and previous) and the **Bookmarks** box lists every mark of the
sheet being shown, with a click to jump and a `×` to remove, `Ctrl+F` opens find and `Enter` walks
the matches, and `Ctrl`+wheel or `Ctrl`+`+`/`-` sets the sheet's text size. The shortcuts press the
controls the sheet already shows rather than re-implementing them, so a shortcut and a click do
the same thing. Selection, bookmarks and text size are editor state in `localStorage`, never
project data, and the selection is found again by rule id after each edit re-renders the sheet.

Still to build, tracked in [construct-parity.md](./Docs/construct-parity.md): a second *editable*
sheet view (the second view that ships is read-only) and per-layer geometry on an imported `.map`
level. The
three-step add dialog (`public/event-sheet.js`) matches the
manual: pick the object, pick the command, then fill the parameters beside the expressions
dictionary.

### What a turn costs, and how it is kept small

Every round of a turn resends the system prompt, the tool list and the conversation so far, so
the fixed part is paid ten times over a long turn. Three files keep that number down. The
techniques are adapted from `Ancestors/Xtremework` (the Unreal plugin), which solves the same
problem against a much larger action catalogue; its pre-built game systems are not used, and its
"live Blueprint generation" corresponds here to the visual-script patterns.

| Concern | File | What it does |
| --- | --- | --- |
| Which tools travel | `server/tool-catalog.js` | A turn is offered the core reads (`project_overview`, `*_query`, `events_get`, `events_catalogue`, `script_list`, the playtest logs) plus `tools_search` and `payload_get`, then only the domains the message names. Every other tool is listed in a compact index in the system prompt: name, argument names, one clause of purpose. `tools_search` finds by what a tool does; a tool called straight from the index also runs, and joins the list from the next round on. |
| What an answer looks like | `server/payload-compact.js` | `null` members are dropped, and a list of four or more records with identical keys becomes `{$cols, $rows}` — the keys are written once instead of once per record. The original is kept in a short-lived cache and the answer carries `$ref`; `payload_get` returns it whole or at one JSON pointer, so compression is never lossy. |
| Script authoring | `server/script-patterns.js` | `events_pattern_list` / `events_pattern_apply` write a pickup, a damaging zone or a zone message in one call with two or three parameters, instead of a model emitting several hundred tokens of rule JSON. The rules that result are ordinary editable rules. |

Measured on the real tool table (54 chat-visible tools, DeepSeek `deepseek-chat`):

| | Characters per request |
| --- | --- |
| Before: system prompt plus every tool schema (54 tools) | 51,900 |
| After: a vague message (core only, 12 tools) | 27,750 |
| After: a message naming one domain (17 tools) | 32,270 |
| `map_query` answer, 25 records | 2,116 → 1,212 (43% smaller) |

On the MCP side the same compaction applies, and a write no longer answers with the whole project:
it returns its report (or `{ ok: true, changed: true }`), which for an imported campaign is the
difference between a few hundred bytes and several megabytes resent on every later round.

Adding a tool needs no registration here: a tool without a domain is core, and a tool with a
domain appears in the index automatically, described by the first sentence of its description.

## Lighting

Doom lights a room with one number per sector, so both sides of a corner are equally bright. The
Environment tab's **Global illumination** and **Sun** sections add what that model cannot express,
and the light objects themselves follow OpenXRay's dynamic-light techniques (source in
`Ancestors/xray-16-latest-nightly`).

| Setting | What it does |
| --- | --- |
| `environment.lighting.mode` | `none` (default, exact palette), `ambient` (fill + sky), `bounce` (also feeds each sector's own light back) |
| `ambient` | flat colour and intensity for surfaces the sector light leaves black |
| `sky` | hemisphere: sky colour up, ground colour down |
| `indirect` | strength of the sector-light bounce (0-2) |
| `exposure` | tone-mapping multiplier (0.1-8) |
| `sun` | one directional light: azimuth/elevation (same convention as the sky disc), colour, intensity, optional shadow map |

World surfaces take the sun and fill **after** the sector light is gamma-mapped, so a project that
leaves these settings off renders byte-for-byte what it drew before. Surfaces carry a per-vertex
normal derived from their first triangle, which the fill and the sun need; the same numbers shade
sprites on the CPU and the water shader through `lightAttenuationNode`.

### Dynamic lights

`shared/dynamic-lights.js` implements the parts of X-Ray's lighting that this renderer can use:

| Technique | In X-Ray | Here | Status |
| --- | --- | --- | --- |
| Attenuation | `1/(a0 + a1·d + a2·d²) − d·falloff` (`LightTrack.cpp:229`) | Same formula in `attenuationAt`, with `falloff` **derived** so the light is exactly zero at its radius, and distance converted with 64 map units = 1 metre | Implemented, unit-tested, measured in pixels |
| Importance | per-object energy sort (`prepare_lights`) | per-frame rank by emittance × screen coverage, `MAX_DRAWN_LIGHTS` = 16 of up to 64 authored | Implemented as an adaptation — the observer is the camera, not each object |
| Fading | `lt_inc = 4`, `lt_dec = 2`, `energy = 0.9·energy + 0.1·test`, clamped to [-0.5, 1] (`LightTrack.h`) | `fadeLight` uses those constants verbatim; a light seen for the first time starts at full, like X-Ray's `bFirstTime` | Implemented |
| Spot lights | `cone` (radians) with a projected shadow | `light.cone` in degrees, smooth step between the inner and outer cosine, Lambert `N·L` from a per-pixel face normal (`viewFacingNormalNode`) | Implemented |
| Deferred accumulation | light volumes shaded into `accum` targets | — | **Not implemented**: this is a forward pass over sixteen lights, so the saving comes from the selection, not from a different pass structure |
| Per-light shadows | `smap` spot depth maps, `shadow_hw` 4-tap hardware PCF, `ps_r2_ls_depth_*` raster bias | A spot lamp with `shadows: true` draws a 1024² depth map from itself (`drawSpotShadow`): a comparison `DepthTexture`, a texgen matrix baked into the lamp's view-projection (depth range per backend — WebGL −1..1, WebGPU 0..1 — and the row flip three applies to depth textures), slope-scaled polygon offset on the occluder pass, a normal offset of 1.5 shadow texels, and four `.compare()` taps averaged | Implemented for spot lights; point lights are unshadowed |

A light object stores `{ color, intensity, radius, cone, attenuation:{constant,linear,quadratic}, shadows }`.
A map may author up to `MAX_AUTHORED_LIGHTS` (64) and only the sixteen that matter are drawn;
`sceneStats().lighting.lights` reports `{authored, drawn, fading, slot0}` so the budget is observable.

**What receives the light.** Sector surfaces, brush surfaces (`brushShading`), sprites and the water
shader all read the same illumination expression. Surfaces are lit by `N·L` with a normal rebuilt
per pixel from screen derivatives and turned toward the camera, so it does not depend on winding or
on a brush's object space: a lamp behind a wall never lights the face you see, as in X-Ray.

**Spot shadows: the traps that broke them before.** Each is a separate bug that drew diagonal
terminators that moved as the camera pitched: sampling the depth map without the y flip three
applies to depth and render-target textures; remapping clip z with `·0.5+0.5` under WebGPU, whose
clip z is already 0..1 (and switching the shadow camera's `coordinateSystem` only after its matrix
was baked); a slope bias taken from screen-space `dFdx(depth)`, which follows the viewer rather than
the lamp. Keep bias on the lamp side: polygon offset in the depth pass plus a normal offset.

**The player's flashlight** (`shared/flashlight.js`) is an engine feature, not a map object, and the
placement is X-Ray's `Torch.cpp`: `FLASHLIGHT_OFFSET` (0.2 m left, 0.1 m up, 0.3 m back, scaled into
the player cylinder) hangs the lamp off the eye along the player's own up axis, and the beam is aimed
at the point the view is looking at half its range away — `m_delta_h` written as the aim it describes
— so it meets the crosshair rather than running parallel beside it. A lamp *at* the eye would hide
every shadow it casts, which is why it is off the view axis. The setting lives in
`project.flashlight` and is listed in `sharedKeys` (`shared/game-levels.js`), and the lit state rides
`progress` across a level change and the save format; a lamp thing in `project.map.entities` was the
first version and stopped existing on the next map, because a map's entities are level data. The
scriptlet (`scriptlets/flashlight.js`) installs the setting and a **game-wide** sheet whose rules are
the feature's scripts: `flashlight_hint`, `flashlight_beam` (`flashlightSet`: colour, intensity,
reach, cone, shadows) and `flashlight_toggle` (`flashlightToggle` on the configured key). It also
retires an old install's lamp and toggle variable. The sheet is the authority: `createFlashlightState`
marks the torch `scripted` when a rule toggles it, and the engine's own per-frame toggle then stays
out of the way — otherwise a press would fire both and cancel itself. A game that only switched the
flashlight on in the Environment tab keeps the engine toggle.

**Proving it reaches the screen.** `sceneStats().probe(x, y)` renders the current scene and reads
one pixel back out of the framebuffer (`renderer.probePixel`). The automation scenario asserts on
those numbers: the sun brightens a wall and leaves the sky alone, and turning the lamps off returns
the pixel to its exact unlit value.

### Camera objects

A camera object carries the fields a Godot `Camera3D` exposes, defined in
`shared/camera-settings.js` and editable in its inspector:

| Field | Meaning |
| --- | --- |
| `cameraProjection` | `perspective` or `orthogonal` |
| `cameraFov` | field of view; vertical by default, horizontal with `keepAspect: width` |
| `cameraNear`, `cameraFar` | clip planes (a far plane before the near plane is refused) |
| `cameraSize` | orthogonal size on the kept axis |
| `cameraKeepAspect` | `width` or `height` |
| `cameraExposure` | multiplies the project exposure while the camera is current |
| `cameraRoll` | roll around the view axis |
| `cameraCullLayers` | world layers this camera draws; empty draws all |
| `cameraActive` | the camera the level starts on (`current` in Godot) |

The orthogonal projection is a second camera kept in step with the first, because three.js cannot
change a camera's projection in place; only the render call has to pick one.

### What a chat turn costs

A turn does **not** send the project. `agentContext` reduces it to counts, sheet and
level names — under 1,000 characters for the imported Doom II campaign on this
machine, whose document is 1.7 MB (about 470k tokens if sent whole; it also used to
trip the old 500k-character guard, so the chat refused to start).

| Part of a request | Size | Notes |
| --- | --- | --- |
| System prompt + chat directive | ~17,000 chars (~4.7k tokens) | Identical every turn; DeepSeek caches the prefix. |
| Tool schemas (52 tools) | ~32,000 chars (~9k tokens) | Also a cached prefix. |
| Project context | < 1,000 chars | Counts and names, never geometry or asset bytes. |
| Earlier exchanges | capped at 24 messages | Text only. |

The chat is also not offered `project_get` or `project_replace`
(`AGENT_EXCLUDED_TOOLS`): the point is to change records, not to ferry the document
through the model. Instead it reads with paged tools, which MCP clients get too:

| Tool | Returns |
| --- | --- |
| `project_overview` | Counts by type, sheets, layers, HUD and campaign summary |
| `map_query` | One page (≤50) of entity/wall/sector/brush/path records, compact fields |
| `events_query` | One page of rules as condition/action *types* |
| `events_get` | One rule in full, ready to edit |
| `assets_query` | One page of asset metadata without the embedded bytes |
| `hud_query` | HUD canvas, fonts, animations and element list |
| `events_catalogue` | Condition/action types with field names and kinds |

`events_add_rule`'s description used to carry the whole command catalogue (13,700
characters on every request); it now points at `events_catalogue`. Every turn reports
`usage` (provider `prompt_tokens`, `completion_tokens`, cache hits, characters sent)
and `budget`, which the Agent window prints under the answer.

The **⚙ Settings** button in the window's header — and the *Set up DeepSeek* action on the
first-run notice — sets the provider for every AI path, without editing `.env` or restarting:

- `GET /api/ai/settings` reports `configured`, `model`, `source` (`saved`,
  `environment` or `none`), `keyHint` (the last four characters) and the suggested
  models. The key itself is never returned.
- `PUT /api/ai/settings` with `{ apiKey?, model?, clearKey? }` stores them. A blank
  key field keeps the configured key. Keys are validated (at least 8 characters, no
  spaces) and models must be a single 1-100 character token.
- `POST /api/ai/settings/test` performs one `max_tokens: 1` completion, so a key is
  proven before it is trusted; it accepts unsaved values.

The file is `data/ai-settings.json` (inside the git-ignored `data/` directory),
written atomically with mode `0600`. The environment (`DEEPSEEK_API_KEY`,
`DEEPSEEK_MODEL`) remains the fallback, and a damaged file falls back to it rather
than stopping the studio. These routes feed `/api/session`, `/api/ai` and the Agent,
so one save changes all three.

## Architecture

- `shared/project.js`: versioned project model, validation and editing helpers.
- `shared/runtime.js`: deterministic condition/action stepping, collision and
  ray intersection primitives.
- `shared/physics.js`: Rapier sector colliders, capsule controller, body/event
  synchronization and fixed stepping.
- `shared/gltf.js`: portable GLB/glTF parsing, resource bundling and validation.
- `shared/scene-edit.js`: shared grid-aware scene transform operations.
- `shared/engine-script.js`: editable Engine starter and shared command metadata.
- `shared/events.js`: validated event hierarchy and branch operations.
- `public/event-sheet.js`: compact rows and searchable command/parameter dialogs.
- `public/pointer-lock.js`: user-gesture pointer-lock requests and explicit errors.
- `public/scene-editor.js`: fly camera, picking, edit handles and placement.
- `shared/surface-batch.js`: merges static world quads into shared buffers and maps a picked triangle back to its wall or sector.
- `shared/game-episodes.js`, `shared/sbarinfo.js`, `shared/game-menu.js`: MAPINFO, SBARINFO and MENUDEF readers whose grammars accept what stock GZDoom archives actually contain.
- `shared/wad.js`, `shared/doom-assets.js`: bounded WAD geometry/image readers.
- `shared/udmf.js`: bounded UDMF parser and native geometry record normalization.
- `server/packages.js`: bounded PK3/directory reading, resource inspection and base-IWAD layering.
- `shared/doom-hud.js`: WAD artwork-to-editable-HUD, face and pickup rule import.
- `shared/player-state.js`: ammo, weapon/key inventory and player feedback signals.
- `shared/hud.js`, `shared/hud-style.js`: HUD schema, bindings, animation and scoped CSS.
- `public/hud-editor.js`, `public/hud-view.js`: WYSIWYG authoring and shared Play overlay.
- `shared/sectors.js`: sector boundary extraction, hole grouping and spatial
  lookup shared by validation, movement and rendering.
- `public/`: browser editor, Canvas layout renderer and Three.js WebGPU/WebGL preview.
- `server/`: local persistence, optimistic revision checks, shared tool
  operations, DeepSeek adapter and official MCP SDK transport.
- `test/`: engine, importer, persistence, HTTP, DeepSeek and real MCP-client tests.
- `Ancestors/`: supplied reference trees; untouched and never served by HTTP.

Project files have `version: 1`, `title`, `map` (vertices/walls/entities),
`environment`, numeric `variables` and `events`, with optional embedded `assets`
and `map.sectors` for visuals. Older projects without these fields still load.
Every mutation is validated
before persistence. All IDs share a namespace. Projects allow up to 20,000
vertices, 20,000 walls, 5,000 objects, 500 rules and 100 variables. WAD imports are
limited to 128 MiB and project HTTP bodies to 128 MiB. Embedded PNG sources are
limited to 6 MiB per image and 48 MiB shared image/model/font data, with up to
3,000 assets. Embedded sounds have a separate 64 MiB total, 12 MiB per source;
ordinary sound file uploads and package WAV/OGG/MP3 resources are limited to
8 MiB before base64 encoding.
WAD image decoding is bounded to 32 million aggregate pixels; malformed image
offsets, counts and posts fail explicitly. Undo history is bounded to 10
snapshots for asset-bearing projects (40 otherwise) to limit memory use.

The server is intended for one local user and one server process. Saves use an
atomic file rename and persist the project together with its revision, including
across server restarts. Exported project files contain only the portable project,
not server revisions. Browser backups can fail when storage is full or restricted;
the UI reports this and keeps edits in memory.

## Next milestones

1. Physics and model integration, sprite animations and richer material editing.
2. Doom II actors, physics/timing, specials, combat and compatibility fixtures
   using user-supplied IWADs or appropriately licensed test data.
3. Richer sector/door/light/audio editors and reusable no-code behaviors.
4. Capability-based extension APIs, richer MCP editing/inspection, AI visual
   draft comparison and integration tests against an opt-in live provider.
5. Implement and verify the GZDoom compatibility target, including UDMF,
   ACS/ZScript/DECORATE, package load order and custom HUD semantics, with
   editable OpenDLE representations and no reverse-compatibility requirement.
   A new browser-native runtime does not inherit these semantics automatically;
   compatibility needs runtime implementation and representative game fixtures,
   not just additional archive readers.

Visual scripting reference: [Docs/visual-scripting.md](Docs/visual-scripting.md).

### Standalone playable export

**Export playable app** produces the finished game, not the studio: a ZIP built by
[server/export-build.js](./server/export-build.js) out of the player page, the engine
modules that page actually imports, the renderer libraries it loads, and the project
data split into files. The editor is not in it — `public/app.js`, the panels, the
scene editor and the studio's HTTP API are all absent, because the payload is the
**import closure** of `public/game/index.html` rather than a copy of `public/`.

The exported folder boots to a **main menu** and plays fullscreen, the way a game
build does:

| Path | What it is |
| --- | --- |
| `index.html`, `game.js`, `menu.js`, `game.css` | the player: main menu, options, level picker, pause, input |
| `render.js`, `audio.js`, `hud-view.js`, `shader-effects.js`, … | engine modules the player imports, and only those |
| `shared/` | engine rules: runtime, physics, actors, ACS, events, sectors, HUD, menus |
| `vendor/three/`, `vendor/three-addons/`, `vendor/rapier/` | the renderer and physics libraries, ready to load |
| `server/game-serve.js` | a dependency-free static server (with range requests) and browser launcher |
| `data/project.json` | a small document: title, map, objects, rules, HUD |
| `data/game.json`, `data/actors.json` | the campaign and the actor table, in their own files |
| `data/assets/` | one file per texture, flat, sprite, sound, model and video |
| `build.json` | manifest: engine version, title, export date, every file and its SHA-256 |

#### No size limit: the archive is streamed

A build has no byte or file-count cap. Payloads that already live on disk — models, EXR/HDR/DDS
skies, the virtual-mesh cache and the Electron runtime — enter the build as `{ file }` sources
and are only read while the archive is written. `writeZipStream` compresses entries up to
16 MiB in memory and streams larger ones from disk with a data descriptor (PNG, JPEG, Ogg, MP4
and other already-compressed formats are stored, not deflated again). ZIP64 records appear only
when a size, an offset or the entry count needs them, so a normal build is a plain ZIP and a
build past 4 GiB or 65,535 files still opens in Info-ZIP, 7-Zip and Windows. The service writes
straight into the HTTP response and the editor saves through the download manager, so neither
holds the archive: exporting the 1.09 GB test campaign (2,462 files) added about 310 MiB to the
service's memory, most of it the project document. A caller may still pass
`limits: { maxBytes, maxFiles }` to `createPortableBuild` for its own quota.

#### Data: split on disk, joined at load

The document is written with `packProject` from
[server/project-folder.js](./server/project-folder.js) — the same split the studio uses
for `data/projects/<id>/` — and each asset's `src` is rewritten to the URL of its file
(`data/assets/brick-1a2b3c4d.png`). That is what turns a 100 MB `project.json` into a
document a person can read plus a folder of real files, like Unity's `Assets/` or
Godot's project directory.

The engine still wants bytes in hand — it decodes a model while it builds the scene —
so `public/game/assets.js` fetches the files once, right before a level starts, and
turns them back into the data URLs the rest of the engine already understands. Only the
level being played is cloned into the runtime, so a campaign costs disk rather than RAM.
`test/game-assets.test.js` covers the join, including a missing file naming the asset it
could not load.

#### The player

`public/game/game.js` is the whole application. It loads `data/project.json` and the sections it
names, installs the menus and HUD a project is expected to have **in memory only** — and only
where they are missing ([`defaults-model.js`](./public/game/defaults-model.js): `installDefaultHUD`
refuses a project that has a HUD, so calling it unconditionally failed every real export with "HUD
already exists") — and then boots into **the game's own main menu**.

That menu is the project's, not the player's: the runtime is created at `gameMenus.entry` (usually
the title screen) and `createHUDView` draws the authored rows — `New game`, `Options`, `Load game`,
`Save game`, `Read this`, exactly what the studio's playtest shows. The shell has no menu markup at
all; it answers what the runtime asks for through `menuRequests`:

| Request | What the player does |
| --- | --- |
| `start`, `{ type: 'start', levelId }` | builds the level's runtime at `playing` and creates the renderer |
| `{ type: 'level', levelId, carryProgress }` | same, carrying the stats and inventory into the next level |
| `{ type: 'save-file' }` / `load-file` | writes a checkpoint document into `localStorage` (`shared/game-checkpoint.js`) |
| `{ type: 'save' }` / `load` (slots) | reports that slots belong to the studio, in `saveStatus` |
| `quit` | closes the window |
| `fullscreen` | toggles fullscreen |

A save file is `shared/game-checkpoint.js`: the player's position, stats, **inventory** (its two Sets
travel as arrays, because JSON turns a Set into `{}`), the live `arrays` grids, the rule variables
and the physics state — and a load re-enters the weapon machine instead of finishing an animation
that was half-played when the file was written. It is deliberately not the studio's
`shared/save-game.js`, which validates a whole runtime against a project.

**The menu does not wait for the GPU.** The renderer is created when a level starts, not when the
game opens: the menu is DOM, so a game boots in a moment and a machine without a usable adapter can
still reach it. The 3D view appears on `start`.

The loop is normally animation frames, with one guard: a window the browser treats as hidden
receives none at all, and the menus are drawn from that loop, so a 200 ms timer steps the game when
frames stop arriving. An occluded game window still has a working menu, and when frames resume the
loop carries on (the timestep comes from timestamps, so nothing runs twice as fast).

**The pointer never owns the keyboard.** Taking or losing pointer lock drops the mouse buttons and
nothing else: the lock can swallow a button's release, but a held movement key is still held, and
clearing the whole key set there stopped a running player dead the first time a click grabbed the
pointer. The same rule applies to the editor's playtest view, and `npm run automation:game` holds `W`
through a shot to prove it.

**The captured mouse belongs to the game, not to a level.** Starting a level *is* the player saying
they are playing, so `playLevel` sets `game.pointerHeld` and the capture is requested as the level
comes up — the very first level of a session used to be the one screen that needed a click in the
view, with the system's cursor sitting over the game. Only a screen the player has to point at
releases it: the game's own menu, or quitting, where `disposeEngine({ releasePointer })` decides. A
level change tears the runtime and the renderer down but keeps the capture, the intermission is a
scoreboard rather than a menu, and `watchPointerCapture()` re-takes the pointer whenever play resumes
without it (once per runtime or screen change; a browser that refuses only rejects the promise, and
the game says so and leaves the click path in charge). `__game.status().pointer` reports
`{ locked, held }`. The editor's playtest follows the same rule through `lockWanted` and
`syncHUDCursor`, except that it deliberately starts with a free cursor — the play dialog's own
controls are clicked while playing.

Input is the engine's: `Escape` in play opens the project's pause screen (`gameScreen = 'pause'`),
`Escape` in a menu goes back (`setGameScreen(runtime, 'return')`), arrow keys and `Enter` move
through rows the way a Doom menu does, and the game's own options screens change `runtime.settings`,
which the shell persists on every `settingsRevision`. The first click or key asks for fullscreen and
creates the `AudioContext`, because both require a gesture.

`public/game/assets.js` fetches the split payloads and puts them back as data URLs before a level
starts — split on disk, joined at load, the studio's own deal. An imported campaign is thousands of
files, so the fetch runs eight at a time with a 20 s deadline per file; a payload that never arrives
is reported (and toasted) instead of hanging the start, and the level goes on with whatever did
load.

**Starting a level cannot hang.** Two deadlines bound it: `PREVIEW_TIMEOUT` (45 s, or the
`previewTimeout` of the page's `#game-config` block, which the automation uses to fail fast) covers
the renderer coming up, and a slow start can be cancelled with `Escape` back to the menu. A renderer
that misses its deadline is not fatal — the level runs, the HUD and the menus work, and the reason is
shown — because a stall in the 3D view must not cost the player their game.

Screen size 11 hides a classic status bar as a whole (`shared/game-view.js: statusBarHidden`). The
player keeps the bar: if the stored setting would hide a bar the project actually has, the start
drops to 10 and says so in the game's message line. A player who finds no bar at the bottom cannot
tell that from a broken build.

**Saves work in the shipped game, and they survive a restart.** Two things were wrong:

- The save and load rows answered with "Save slots belong to the studio; this build saves through
  the game's own save files" — a sentence about the studio in a product that has no studio. Slots are
  now real: `{ type: 'save', slot }` writes the engine's own record (`captureGameSave`) through
  `shared/player-saves.js`, `{ type: 'load', slot }` rebuilds the level the record names
  (`restoreGameSave`, then the physics state once the collision world exists) and resumes there, and
  `runtime.saveSlots` publishes what each slot holds so the project's own save screen prints
  `MAP01 / <date>`. A whole-game save file is the same record in the `shared/save-files.js`
  envelope, so a player can move one between this game and the studio.
- **The port is the storage.** A browser keeps `localStorage` per origin, and the game is served
  from `http://127.0.0.1:<port>`; asking the system for a free port on every launch gave every run a
  new origin, so settings and saves were thrown away at the next start (measured: the same port keeps
  them, a different one does not). `server/game-port.js` derives the port from the game's slug, the
  server walks forward if that port is taken (and says the session will not keep saves), and `0`
  still means "any free port" for a test.

`npm run automation:game` builds a **bundled** export from the campaign open in the editor (or a
small authored fixture when the library is empty), starts it the way `launch.sh` does — the build's
own Electron, its own server — and drives the real player window over CDP. It checks the engine
menu's rows, the keyboard, and that starting a level reaches play with a bar at the bottom of the
screen. The bundled `main.js` takes `--automation-port <port>` for exactly that; a player never
passes it.

Requirements for the portable build: Node.js 22+ and a browser. The bundle is bounded
(128 MiB, 10,000 files), uses safe relative paths only, and writes a zip the project's
own archive reader accepts.

#### The bundled runtime: nothing to install

**Export playable app** offers two builds, because "standalone" means two different things:

| | Small build (`runtime=portable`) | Runs on any computer (`runtime=bundled`) |
| --- | --- | --- |
| Size | a few MB plus the game's assets | about 120 MB empty, 150-180 MB with an imported game's artwork |
| Needs on the player's machine | Node.js 22.2+ and a browser | nothing |
| Runs by | `launch.cmd` / `launch.sh` | double-clicking the game |
| macOS | supported | not supported (see below) |

The bundled build copies Electron into the zip: the game's own Node.js and Chromium,
which is what makes a clean machine work. Nothing is rebuilt or patched — the runtime is
the version the studio itself runs on, so the renderer behaves the same in the editor and
in the shipped game. `server/electron-runtime.js` resolves it: the studio's own
`node_modules/electron/dist` when the target is this machine, otherwise the release zip
from `@electron/get`, unpacked once into
`data/.electron-runtimes/v<version>-<platform>-<arch>/` (gitignored) and reused offline
after that. A half-finished unpack never looks complete: it happens under a `.partial`
name and is renamed when the archive is fully out.

The layout is Electron's, unchanged: the runtime sits at the top of the folder and the game
is `resources/app` beside it, where Electron looks for it. `main.js` (generated per build,
[server/export-build.js](./server/export-build.js)) starts the same
`startGameServer` from `server/game-serve.js` a portable build's launcher starts, and opens
it in a `BrowserWindow` created with **`fullscreen: true`** — a game boots, not a website.
It grants only the permissions a game needs (pointer lock, fullscreen), refuses remote
navigation, and keeps `F11` as a fullscreen toggle. There is no project store and no studio
API behind it: the window can reach the game folder and nothing else.

The executable is renamed to the project title (minus what a file system refuses) so the
folder reads as a game rather than as a browser; `resources/default_app.asar` is dropped
because it is only Electron's placeholder app. Copied files keep just two modes — `0755`
for anything that was executable, `0644` for the rest — because source distributions are
often `0777` and shipping that would hand every player a world-writable game folder.

**macOS is deliberately not a bundled target.** An `Electron.app` survives a zip only if
its framework symlinks do, and it has to be signed before a machine that did not build it
will open it; an unsigned copy is an app the Finder refuses to launch. A macOS export
therefore uses the portable build, and the UI says so instead of producing a bundle that
will not open.

## License and references

OpenDLE: Studio uses the **OpenDLE: Studio Source-Available Commercial License v1.0**;
see [LICENSE](./LICENSE). It replaces the earlier local GPL declaration before
any public release. It is **not open source**. The license is effective
25 October 2026 and is self-drafted, not represented as legally reviewed.
The licensor is **Oleksandr Prokuronov**, acting as an individual.
Contact and royalty reporting: **korbazster2@gmail.com**. Payment instructions
are disclosed privately, case by case; bank details need not be published.
Bulgarian law governs, subject to applicable mandatory protections; court
jurisdiction is determined by applicable law. Future accepted terms may choose
a different governing law without automatically rewriting existing agreements.
Third-party npm dependencies retain their respective licenses; these terms do
not relicense third-party code or reference trees.

### Publishing on GitHub

The license permits source inspection, private modifications and distributing games
with their required runtime, but not independent redistributed engine forks.
Public GitHub repositories necessarily carry GitHub's platform viewing/forking
permissions; contribution-only forks are allowed, not independent engine releases.
Keeping all source forks technically impossible is incompatible with a public
GitHub repository.

The royalty basis is per-game lifetime **developer receipts** after store/payment
fees, sales taxes and refunds, not accounting profit:

Games generating **no receipts throughout their lifetime** are permanently
exempt under this license version: no royalties, minimum/license fees or royalty
reports are owed to the licensor. This does not waive government taxes or
third-party obligations. Free-to-download or non-profit status alone is not an
exemption: ads, game-related donations, sponsorships and optional purchases count
as receipts. Later monetization follows the normal threshold without charging
for the earlier zero-receipts period; a zero-receipts month does not erase an
existing balance or an already-triggered reporting obligation.

| Lifetime receipts | Total royalty (without subsequent refunds) |
| --- | --- |
| USD 9,999 | USD 0 |
| USD 10,000 | USD 200 |
| USD 12,000 | USD 240 |

The USD 200 becomes payable at the threshold, not only after further sales.
Afterward, 2% of each month's receipts is payable. Reports/payments are due
within 30 days after calendar month end. There is no automatic store withholding.
Before a game first reaches USD 10,000, no registration, revenue disclosure,
reports or financial evidence must be provided to the licensor. Developers
track the threshold themselves; the first report includes lifetime totals,
without separate reports for earlier below-threshold months.
Reports are self-declared statements, not routine submissions of store or bank
documents. The licensor may expressly accept figures on trust, waive supporting
documents, or simplify/waive reporting in writing for specified games and periods.
For example, accepting a self-declared USD 13,000 total without proof still
means USD 260 total royalties before prior payments/credits, unless payment is
separately waived or reduced. Financial records required by law remain required.
Payment is due only after private payment instructions have been supplied.
Until then, royalties accrue without being late; reports remain due on schedule.
If instructions arrive after the normal deadline, agree a payment date in
writing. The licensor may expressly waive payments or agree to a lower amount
in writing for an identified game and periods; silence is not a waiver, and
future royalties remain unchanged unless expressly agreed.
Game creators keep their own content; publishing does not require releasing
their private source modifications. Read the license for scope and deductions.

Contributions are voluntary. Before merging, obtain explicit contributor
permission to use, sublicense and relicense the submitted code in future releases;
a pull request alone is not sufficient under this license. Contributors keep
copyright. There is **no annual expiry**. When updated license terms are
presented through the finalized notice procedure, tool use outside the
educational fallback requires explicit acceptance, including when using an
older engine version. Declining is not automatic acceptance of unknown terms.
Users may keep their already-obtained version for private, non-commercial
learning, teaching and research under their last accepted license, including
private exercises and prototypes, without annual expiry. This fallback does
not permit monetization, paid development services, development for commercial
release, new public game releases (even free ones), source redistribution or
access to newer engine versions. Existing royalties and reporting remain due.

Already-released game builds remain distributable/playable under their original
terms, including royalties on future receipts and the zero-receipts exemption.
Outside the private educational fallback, new games, updates, ports and DLC
developed after notice require acceptance and
follow the newly accepted terms, without retroactively changing older builds.
Acceptance does not reset game receipts or charge the threshold royalty twice;
mixed-release/bundle revenue allocation must be specified in updated terms.

Online license checking and changed-term acceptance prompts are **planned only,
not implemented**. Until the notice-and-acceptance mechanism is implemented and
actually presents updated terms, accepted tool permissions continue without a
time limit. Publishing new terms alone does not block tool use. No online check,
registration or periodic renewal is currently required. Notice, acceptance
records and offline behavior must be specified before activation. Qualified
legal review remains recommended, not a condition suspending the license grant.

Before publishing, inspect the actual upload: `.gitignore` excludes local
`Ancestors/`, `Projects/`, `data/`, `.env` and installed dependencies, but does not
remove previously tracked files and does not protect manual ZIP uploads.
Do not upload proprietary Construct distributions, commercial IWADs, mods without
redistribution permission, saved projects containing their assets, or secrets.
Keep dependency licenses/notices when redistributing those components and review
transitive dependencies and any copied code. This is licensing guidance, not a
completed provenance audit or legal advice.

The supplied GZDoom tree declares GPL v3 and includes additional component
notices. GDevelop's engine/editor code declares MIT; its name and logo are
reserved by their owner. Their references informed the WAD record layout and
condition/action design; no engine/editor implementation or branding was copied
into this foundation. `Ancestors/` retains its own licenses and notices;
its GPL components cannot simply be relicensed under these commercial terms.

The supplied `Ancestors/Construct2/` contains Windows distributions, not an
open-source reference implementation. Its executables were not run, decompiled,
copied into OpenDLE or served by the local server. Construct's name, software and
assets remain their owners' property. Workspace patterns were informed by the
[official Construct 3 interface documentation](https://www.construct.net/en/make-games/manuals/construct-3/overview/the-interface)
and implemented independently.

Doom and Doom II are names belonging to their respective owners. Users must
provide game data they are entitled to use. This project does not distribute
commercial IWADs or imply endorsement by the upstream projects.
