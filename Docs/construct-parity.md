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
| System: time | partial | `everySeconds` and `oncePerTic` exist, and `setTimeScale` scales the game clock (0 freezes it) with `timescale`, `wallclocktime`, `wallclockdt`, `tickcount` and `fps` reading the clocks; per-object time scale is absent |
| System: Wait / Wait for signal | partial — `emitSignal` / `onSignal` deliver signals, but `Wait` needs an action scheduler that can resume a rule mid-list, so `Wait` and `Wait for previous actions to complete` are absent |
| System: Trigger once while true | partial | the rule's **Once** flag does it at event level; the manual's version can sit mid-chain |
| System: groups | done | `eventGroups` + `setGroupActive` + `groupActive` |
| System: layers | partial — a layer carries `parallaxX`/`parallaxY` (0-4), `elevation`, `opacity` and a `ui` flag, and sprites and models are drawn through `layerTransform` (`shared/world-tools.js`); the World layers panel edits them. **Layer scroll, scale and blend mode are not implemented**, and `opacity` is stored and validated but not yet applied to the material |
| System: layouts | partial | campaign levels (`game_level_select`, `loadGameLevel`, `finishLevel`) rather than layouts; no `Restart layout`, `Recreate initial objects` |
| System: memory management, loaders | n/a | assets stream per level; no loader-layout progress model |
| System: save slots / JSON save | partial | save files (`saveGame`/`loadGame` slots, `saveGameState`, `saveVariables`) exist; `SaveStateJSON` / `Load from JSON` are not exposed to rules |
| System: display, fullscreen, canvas snapshot | partial | `requestFullscreen` and render-resolution settings exist; no canvas snapshot or scaling-mode actions |
| Picking: `pickAll`, by property/variable, nearest, random, count | done | plus `pickNearest`, `pickByProperty`, `pickByVariable`, `pickRandom`, `pickedCount` |
| Picking: ordered `For each` | done | `forEachOrder` fixes the visit order of a per-instance rule by an instance property |
| Picking: `Pick by highest/lowest`, `Pick Nth instance`, `Pick overlapping point`, `Pick last created` | done | `pickExtreme` (with the manual's Pick all tied), `pickNth` (from either end), `pickOverlappingPoint` (2D, honouring a turned box), `pickLastCreated` |
| Common plugin conditions/actions (destroy, spawn, position, angle, size, opacity, visibility) | done | the entity and instance-property commands cover them |
| Sprite / Text / Sprite font expressions | partial | expression reads exist through `property(id, name)`; the per-plugin expression lists are not mirrored one-to-one |
| Array / Dictionary / JSON | partial | project arrays with `array()`, `arrayrows`, `arraycolumns`, `setArrayCell`, `addToArrayCell`; no dictionary or JSON parsing commands |
| Audio | partial | `playSound`, `playAssetSound`, volume settings; no per-channel bus model |
| Keyboard / Mouse / Touch / Gamepad | done | `keyPressed`, `keyHeld`, `mouseMoved`, pad conditions and the gamepad settings |
| Browser / storage plugins | n/a | the game runs in Electron and its own store |

## Expressions

| Group | State |
| --- | --- |
| Maths (trigonometry, interpolation, bits, rounding, distance, choose) | done, plus `LoopIndex`. Trigonometry stays in **radians** and `find` stays case-sensitive (`findci` is the insensitive one) — changing either would silently change existing projects |
| Text (`left`/`right`/`mid`, search, tokens, `zeropad`, `stringsub`, URL encoding, `regex*`) | done |
| Type/value conversions (`str`, `number`, `float`, `int`, `rgb*`, `HexColor`, `ColorToHexString`) | partial — colours are `#rrggbb` text here, so the numeric-colour helpers have no counterpart |
| Time (`dt`, `time`, `fps`, `tickcount`, `timescale`, `wallclock*`) | done |
| Layout/layer expressions (`ScrollX`, `LayerToCanvasX`, `ViewportWidth`, …) | not done — a 2D level exists (orthogonal camera following the player, `shared/level-view.js`) but layer scroll/parallax coordinates are not modelled |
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
| Multiple sheet views, bookmarks list | not done |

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

Still open:

1. **Opacity on the material.** The value is stored, validated and returned by `layerTransform`, but
   sprite materials are shared between sprites, so multiplying `material.opacity` would fade every
   sprite that shares it. Doing it properly means a per-layer material variant.
2. **Layer scroll and scale** (Construct's `Set layer scroll`/`Set layer scale`), which need the
   scroll offset and the layer's own zoom in the same transform.
3. **Walls, sectors and brushes on a layer.** Only sprites and models go through `layerTransform`
   today; the geometry builder places walls and floors in the level's own space.
4. **Blend modes.**
5. Verification to add: a node's world position read back through the CDP harness with the camera
   moved, rather than a screenshot.

## Suggested order for what is left

1. The remaining pick conditions and ordered `For each` — small additions to `matchCondition`, and
   they finish the picking model.
2. `Ctrl`+drag duplication, then **event sheet includes** — includes change the project structure
   and the tool catalogue, so the sheet has to be able to talk about another sheet first.
3. Function **Copy picked** and **Asynchronous**, and calling a returning function from inside an
   expression (Construct's `Functions.MyFunction(...)`), which needs a dotted call syntax.
4. Group and comment colours, then BBCode in comments.
5. `Wait` and a time scale, if the scheduler and the clock are wanted for anything else.
