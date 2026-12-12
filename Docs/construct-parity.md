# Construct 3 parity tracker

Where this engine stands against the Construct 3 manual in `Ancestors/construct-3.pdf`
(1220 pages). The manual's relevant chapters are extracted to
`.cache/construct/construct-relevant.txt`, which is gitignored and produced by trimming the PDF to
the event-sheet editor, the behaviours, the plugins this engine has a counterpart for, and the
System object's conditions, actions and expressions.

Legend: **done** — implemented and tested here. **partial** — the behaviour exists but differs.
**not done** — identified, not built. **n/a** — the manual describes something this engine is not
(a 2D DOM layout engine, a store, a social platform).

## Conditions and actions

| Area | State | Notes |
| --- | --- | --- |
| System: build the tests the manual documents | done | `evaluateExpression`, `betweenValues`, `betweenAngles`, `clockwiseFrom`, `withinAngle`, `valueIsType`, `testRegex`, `timeCompare` |
| System: loops | done | `repeat`, `forLoop`, `repeatWhile`, `stopLoop`, `LoopIndex()` / `LoopIndex(name)` |
| System: Else | done | `elseEvent`, including chains and sub-event positions |
| System: variables | done | `setVariable`, `addVariable`, `subtractVariable`; object variables via `setObjectVariable` / `addObjectVariable`; the sheet's **Event variables** box adds, edits and removes project variables |
| System: time | done — `everySeconds` and `oncePerTic`, `setTimeScale` for the game clock (0 freezes it) with `timescale`, `wallclocktime`, `wallclockdt`, `tickcount` and `fps` reading the clocks, and `setPickedTimeScale` for one object's own clock, which its sprite animation and scripted movement follow, readable as `property(id, "timeScale")`. Rapier bodies and glTF model mixers still run on the world clock |
| System: Wait | done for actions — `wait` seconds parks the rest of the action list on `state.waits` and the phase that owns the rule resumes it as a condition-less rule with the same owner and picks. Sub-events are **not** deferred (Construct defers them too, but only because its scheduler owns the whole rule), and a `wait` in an untriggered rule restarts every tick exactly as Construct's does — the usual guard is the rule's **Once** flag or a loop |
| System: Wait for signal | done — `waitForSignal` parks the rest of an action list until the named signal arrives, with the owner and picks it started with |
| System: Wait for previous actions to complete | n/a — no action is asynchronous, so the barrier has nothing to wait for |
| System: Trigger once while true | done — the `triggerOnce` condition sits in a rule anywhere in its condition list and is answered after the others: the rule runs on the frame they become true and again the next time they do |
| System: groups | done | `eventGroups` + `setGroupActive` + `groupActive` |
| System: layers | done for the object layer — a layer carries `parallaxX`/`parallaxY` (0-4), `elevation`, `opacity`, `scrollX`/`scrollY`, `scale`, `blend` (normal/add/multiply/screen) and a `ui` flag, all edited in the World layers panel and applied to sprites, sprite planes, models and a brush level's own geometry through `layerTransform` |
| System: layouts | partial | campaign levels (`game_level_select`, `loadGameLevel`, `finishLevel`) rather than layouts, plus `restartLevel` (Restart layout) and `recreateInitialObjects` (Recreate initial objects) |
| System: memory management, loaders | n/a | assets stream per level; no loader-layout progress model |
| System: save slots / JSON save | partial | save files (`saveGame`/`loadGame` slots, `saveGameState`, `saveVariables`) exist; `SaveStateJSON` / `Load from JSON` are not exposed to rules |
| System: display, fullscreen, canvas snapshot | partial | `requestFullscreen` and render-resolution settings exist; no canvas snapshot or scaling-mode actions |
| Picking: `pickAll`, by property/variable, nearest, random, count | done | plus `pickNearest`, `pickByProperty`, `pickByVariable`, `pickRandom`, `pickedCount` |
| Picking: ordered `For each` | done | `forEachOrder` fixes the visit order of a per-instance rule by an instance property |
| Picking: `Pick by highest/lowest`, `Pick Nth instance`, `Pick overlapping point`, `Pick last created` | done | `pickExtreme` (with the manual's Pick all tied), `pickNth` (from either end), `pickOverlappingPoint` (2D, honouring a turned box), `pickLastCreated` |
| Common plugin conditions/actions (destroy, spawn, position, angle, size, opacity, visibility) | done | the entity and instance-property commands cover them |
| Sprite / Text / Sprite font expressions | partial | expression reads exist through `property(id, name)`; the per-plugin expression lists are not mirrored one-to-one |
| Array / Dictionary | done | project arrays with `array()`, `arrayrows`, `arraycolumns`, `setArrayCell`, `addToArrayCell`, and project dictionaries with `dictionary()`, `dictionaryhaskey`, `dictionarykeycount`, `dictionarykeyat`, the three Dictionary actions and the two conditions — both authored in the Environment tab and carried by a save |
| JSON | done for reading | `jsonget`, `jsonhas`, `jsoncount`, `jsonkeys`, `jsonvalid` over any JSON text, with a bounded parse cache and a literal document checked in the editor. Writing JSON, and loading a document from a file, have no counterpart |
| Audio | partial | `playSound`, `playAssetSound`, volume settings; no per-channel bus model |
| Keyboard / Mouse / Touch / Gamepad | done | `keyPressed`, `keyHeld`, `mouseMoved`, pad conditions and the gamepad settings |
| Browser / storage plugins | n/a | the game runs in Electron and its own store |

## Expressions

| Group | State |
| --- | --- |
| Maths (trigonometry, interpolation, bits, rounding, distance, choose) | done, plus `LoopIndex`. Trigonometry stays in **radians** and `find` stays case-sensitive (`findci` is the insensitive one) — changing either would silently change existing projects |
| Text (`left`/`right`/`mid`, search, tokens, `zeropad`, `stringsub`, URL encoding, `regex*`) | done |
| Type/value conversions (`str`, `number`, `float`, `int`, colours) | done in this engine's own representation — colours are `#rrggbb` text, so `rgb`/`rgba` build one, `colorr`/`colorg`/`colorb`/`colora` read a channel and `colorlerp` mixes two. Construct's packed-number colour helpers (`HexColor`, `ColorToHexString`) have no counterpart because there is no packed number here |
| Time (`dt`, `time`, `fps`, `tickcount`, `timescale`, `wallclock*`) | done |
| Layer expressions (`LayerScale`, `LayerOpacity`, parallax, scroll, elevation) | done — `layerscale`, `layeropacity`, `layerparallaxx`, `layerparallaxy`, `layerscrollx`, `layerscrolly`, `layerelevation`, each taking a layer id or name and refusing an unknown one in the editor |
| Layout/viewport expressions (`ScrollX`, `ViewportWidth`, `LayerToCanvasX`, …) | not done — a 2D level exists (orthogonal camera following the player, `shared/level-view.js`) but the viewport size is the renderer's and is not published to the runtime yet |
| System (`LoopIndex`, `ObjectCount`, `ProjectName`) | partial — `LoopIndex` and `count(type)`; no project metadata expressions |
| Save/loader/memory (`SaveStateJSON`, `LoadingProgress`, `ImageMemoryUsage`) | n/a |

## Event sheet interaction

| Behaviour | State |
| --- | --- |
| Three-step add dialog: object → command → parameters | done (`public/event-sheet.js`) |
| Command search in the add dialog | done |
| Expressions dictionary beside the parameters | done (`EXPRESSION_HELP`), without autocomplete or call tips |
| Row marks: inverted, trigger, repeating | done |
| `- or -` divider between conditions of an OR block | done |
| Per-rule AND/OR, sub-events, groups, comments | done |
| Drag to reorder rules, conditions and actions | done (with a grip) |
| **Else** event | done (as the `elseEvent` condition) |
| **Loops** in the sheet | done (`repeat`, `forLoop`, `repeatWhile`) |
| Row selection: click a rule, condition, comment or group | done |
| Keyboard: arrow-key row selection (`Up`/`Down` between rows, `Left` back to the rule, `Right` into its conditions) | done |
| Keyboard: `Ctrl+Left`/`Ctrl+Right` indent and de-indent the selected rule | done |
| Keyboard: `C` add condition, `A` add action, `S` sub-event, `E` event, `G` group, `Q` comment, `D` disable, `I` invert, `Y` OR, `X` Else, `Enter` edit, `Delete` delete | done |
| Keyboard: `F2` bookmark, `Ctrl+F2`/`Shift+F2` next/previous, `Ctrl+F` find with `Enter` for the next match, `Ctrl`+wheel text size | done |
| `Ctrl`+drag duplication of a rule, condition or action | done — a rule brings its sub-events with new ids |
| `V` add variable | done — an "Event variables" box in the sheet lists the project's variables, adds, edits and removes them, and `V` opens it with the cursor in the name field |
| Selection survives an edit | done — the sheet re-renders on every edit, so the row is found again by id |
| Group colours (background and text) | done — two colour fields in the group dialog |
| Comment colours | done — a colour field on each rule |
| BBCode in comments and group descriptions | done — `[b]`/`[i]`/`[u]`/`[s]`/`[code]`/`[h1]`-`[h4]`/`[small]`/`[mark]`/`[sub]`/`[sup]`/`[item]`, rendered as DOM so a pasted tag stays text |
| Event sheet **includes** | done — an include row runs another sheet's rules at its own position; cycles are refused, a diamond runs the shared sheet twice |
| **Functions** (parameters, return values, `Set return value`) | done — `project.functions`, a call action, `parameter("name")` and `setReturnValue`; calls pass up to four arguments positionally and store the result in a named variable, which is this engine's shape rather than Construct's dotted expression call. **Copy picked** and **Asynchronous** are not implemented |
| Breakpoints / debugger | n/a — no debugger in this editor |
| Bookmarks list | done — the **Bookmarks** box in the sheet's chrome names every bookmarked rule of the sheet being shown, jumps to one on a click and removes a mark with its `×`. Marks are per rule id in `localStorage`, so a mark whose rule lives in another sheet stays stored and is listed where that rule is drawn |
| Multiple sheet views | partial — a second **read-only** view lists another sheet's rules in order and opens one in the main view; there is still only one editable sheet on screen |

## 2D levels

A 2D level here is the same map seen through an orthogonal camera that follows the player:
**Top-down 2D** (the manual's default layout) or **Side-on 2D**, chosen in the Environment tab,
which creates the camera and the start rule that switches to it. The camera is an ordinary camera
object — it can be moved, resized with the orthographic size, or switched away from by any camera
action — and the map's own geometry still gives the depth, with sprites and planes as the objects.
What a Construct layout has and this does not: **layers with their own parallax, scroll, scale and
opacity**, a 2D-only authoring surface (no sectors), and the layer/layout expressions.

### 2D as an interface over the 3D view

A layer marked **As interface** (`ui: true`) places its members relative to the camera instead of
the level, so a 2D scene can be laid over the 3D view as UI: the layer's parallax is ignored, the
member keeps its offset from the camera as it moves, and its `elevation` decides how far in front of
the camera it sits — negative for a top-down view, whose camera looks down, so the interface layer
wants an elevation that puts it below the camera's own height. Objects on such a layer are still
ordinary map objects: they can be moved, animated and switched by rules.

### Layer parallax — what is done and what is not

Done: the fields and their clamping (`setWorldLayer`), validation (`shared/project.js`),
`layerTransform`/`transformFor` with unit tests, the World layers panel controls, and the renderer
applying the offset to sprites and models through one lookup per node that is skipped entirely when
no layer asks for a transform.

Verified in the running view: `npm run automation:layers` reads the positions the 3D view actually
drew, moves the camera twice, and holds an object on the world layer still while an object on a
`parallaxX: 0` layer tracks the camera and lands at the same place in view. That check found the
offset's sign inverted — the drawn position is the authored position **plus**
`(1 - parallax) × camera`, because an object appears at `world - camera` — so a half-parallax
backdrop had been moving half again faster than the world instead of drifting behind it.

The level's own geometry now takes the same offset when the level is made of **brushes**: a brush
carries a layer id, the renderer keeps one group per layer and moves it, and a batch is keyed by
material *and* layer so two brushes of the same material on different layers do not share a mesh.
`npm run automation:layers` checks the geometry as well as the objects.

Still open: an **imported `.map`/WAD level**, whose geometry is `map.walls` and `map.sectors` merged
into shared static buffers rather than brushes. There is no brush to hang a layer on — a sector is
bounded by several walls and so does not belong to one layer — which is a design question rather than
a missing hook. Note that the object half is what Construct itself has: in Construct a layer only
ever carries objects.

Opacity is applied now: a sprite on a faded layer gets a copy of its material and the layer's
opacity multiplies its own, so fading a background does not fade the characters on it.

## Suggested order for what is left

1. **An imported level's geometry on a layer.** Brush levels are covered; a `.map`/WAD level's
   walls and sectors are merged into shared static buffers with no per-layer source, and a sector
   bounded by several walls does not belong to one layer — a design question, not a missing hook.
2. **A second editable sheet view.** One sheet is editable at a time; the second view is read-only,
   because the sheet is a single rendered list and a second editor would mean parameterising all of
   it.

