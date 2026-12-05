# Keyboard and pointer shortcuts

These are OpenDLE Studio's built-in shortcuts. They depend on the active tab,
selection, tool and focused control; click the relevant viewport or tree first.
Text fields retain their usual typing, clipboard and undo behavior. `Ctrl/Cmd`
means Ctrl on Windows/Linux or Command on macOS, where both are supported.
Native browser and operating-system shortcuts are not listed.

## General editor

| Shortcut | Action |
| --- | --- |
| F1 | Open engine documentation. |
| Ctrl/Cmd+Z | Undo. |
| Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y | Redo. |
| Escape | Close an open menu or text prompt, or cancel the active viewport drag as described below. |

Undo/redo is unavailable while typing in an input, textarea, select or editable
field, and the play dialog handles its own input. Some actions below are only
available when the indicated selection or tool is active.

## Layout editor: selection and editing

| Shortcut | Action |
| --- | --- |
| Ctrl/Cmd-click or Shift-click | Toggle brushes, brush components or sector surfaces in the selection. Ctrl/Cmd-click also toggles supported objects and paths. |
| Drag from empty space in 2D | Draw a selection box. Shift adds to the existing selection. |
| Ctrl/Cmd-drag | Draw a selection box in 2D or 3D; add Shift to extend the existing selection. Escape cancels the box and restores the previous selection. |
| Ctrl/Cmd+A | Toggle all brushes, or all faces, edges or corners of the selected brushes. With a sector selected, toggle all editable sectors. |
| Ctrl/Cmd+I | Invert the brush/component or sector selection. |
| Delete | Delete the selected brush, brush components, object, path or waypoint. |
| Backspace | Delete those selections in the **2D** layout view; while a cut is active it removes the last cut point instead. |
| Ctrl/Cmd+D | Duplicate selected brushes or selected objects. |
| Ctrl/Cmd+C / Ctrl/Cmd+V | Copy / paste selected layout objects; this is not brush-component copy/paste. |
| Escape during a drag | Cancel the drag. |
| Escape while drawing a path | Finish drawing the path. |
| Double-click an object | Open its script. |

The selection box previews its result while dragging. Component boxes select
only components of brushes already selected when the box starts. In 3D, a
Ctrl/Cmd-click toggles the hit without dragging a box; Shift-click also toggles
brushes and components. Editable text and other tabs do not invoke layout
deletion shortcuts.

### Brush component modes and tools

The mode digits require a brush or component selection and the layout tab.

| Shortcut | Action |
| --- | --- |
| 1 | Object mode. |
| 2 | Face mode. |
| 3 | Corner (vertex) mode. |
| 4 | Edge mode. |
| Shift+E | Extrude selected faces; enter a distance in the prompt. |
| Shift+I | Inset selected faces. |
| Shift+R | Loop cut the selected edge. |
| Shift+F | Create a face from selected corners. |
| Alt while moving a component | Bypass grid snapping. Numeric inspector fields can also set precise coordinates. |

Face, edge and corner modes preserve corresponding component selections when
possible. In 3D, selected corners and edges have axis arrows; edge mode draws
and picks edges through geometry. Surface meshes and solid brushes have
different operation limits; the engine docs list them with the code that enforces
them (`shared/editable-mesh.js`, `shared/geometry-cut.js`).
Escape closes the extrusion amend controls; undo reverses the extrusion.

### Cutting and knife tools

| Context | Shortcut | Action |
| --- | --- | --- |
| Sector cut / stairs / tunnel / shape | Enter | Finish the current cut. |
| Sector cut / stairs / tunnel / shape | Backspace or Delete | Remove the last point. |
| Sector cut / stairs / tunnel / shape | Escape | Cancel the draft. |
| 3D wall shape | Enter | Select the closed outline. |
| 3D wall shape | Backspace | Remove the last point, or resume editing a selected outline. |
| 3D wall shape | Delete | Delete the selected outline to make an opening; while drawing, remove the last point. |
| 3D wall shape | Escape | Cancel the outline. |
| 3D wall shape | Alt while placing points | Bypass grid snapping. |
| 2D brush clip | Enter | Clip the brush. |
| 2D brush clip | Shift+Enter | Keep both halves. |
| 2D brush knife | Enter | Split into both halves. |
| 2D brush clip or knife | Backspace / Escape | Remove the last point / cancel. |
| 2D brush clip or knife | Alt while placing points | Bypass grid snapping. |
| 3D mesh knife | Enter / Escape | Apply the path / cancel it. |
| 3D mesh knife | Backspace or Delete | Remove the last point. |
| 3D mesh knife | Shift while placing | Snap an edge point to quarters, or snap near the face center. |
| 3D mesh knife | Ctrl/Cmd while placing a free point | Snap to the assigned texture's pixel grid, when its dimensions and UV basis permit it. |

Mesh knife paths must visit each face at most once; switching tools applies a
valid path. Clicking the first point closes an interior loop.

### Layout view and transforms

| Shortcut | Action |
| --- | --- |
| 2D: middle-drag or right-drag | Pan the layout. A stationary right-click opens its context menu. |
| 2D: mouse wheel | Zoom around the pointer. |
| 3D: hold right mouse button and move mouse | Look around; a stationary right-click opens the context menu. |
| 3D: hold right mouse button and W/A/S/D | Fly forward / left / backward / right. |
| 3D: hold right mouse button and Q/E | Fly down / up. |
| 3D: hold right mouse button and Shift | Fly faster. |
| 3D: mouse wheel | Adjust fly speed. |
| Alt during supported move, face, edge, corner or waypoint drag | Bypass grid snapping. |
| Shift during a volume Form drag | Resize symmetrically around the center. |
| Ctrl during a 3D rotation | Bypass the 45-degree rotation detents. |

## Node editor

See the [node editor guide](./node-editor.md) for tool and transform details.
Viewport tool shortcuts require focus in the node viewport; camera keys take
precedence while flying.

| Shortcut | Action |
| --- | --- |
| Q / W / E / R / T | Select / Move / Rotate / Scale / Shape. |
| Ctrl/Cmd-click or Shift-click a node | Toggle it in the selection. |
| Ctrl/Cmd-drag | Box-select nodes in 2D or 3D; add Shift to extend the selection. |
| Ctrl/Cmd+A / Ctrl/Cmd+I | Toggle all / invert node selection in the viewport or tree. |
| Escape | Cancel an active transform or selection box. Ctrl/Cmd+Z during a preview also cancels it. |
| Ctrl during a transform | Bypass snapping; during rotation also bypass the 45-degree detents. Hold it after starting the drag. |
| Alt during a 3D Move drag | Bypass grid snapping. |
| Shift during a Shape drag | Resize symmetrically. |
| 2D: middle-drag or Alt+left-drag | Pan. |
| 2D: mouse wheel | Zoom around the pointer. |
| 3D Fly: right-drag; W/A/S/D, Q/E, Shift | Look; move, lower/raise, or move faster while holding the right button. Wheel changes speed. |
| 3D Orbit: left-drag / right-drag / wheel | Orbit / dolly / zoom. Middle-drag also starts orbit; Alt+left-drag starts orbit unless it starts a 3D Move on a node. |

### Node tree

Focus the tree for these shortcuts. Duplicate, reorder and delete require an
appropriate single selection.

| Shortcut | Action |
| --- | --- |
| Ctrl/Cmd+D | Duplicate the selected node. |
| Ctrl/Cmd+Up / Down | Reorder the selected node among siblings. |
| Delete | Delete the selected node. |
| F2 | Rename the selected node. Enter accepts; Escape cancels. |
| Up / Down | Select the previous / next visible tree row. |
| Left / Right | Collapse / expand a branch, or move to the parent / first child. |
| Home / End | Select the first / last tree row. |

## Agent window

**Menu → Agent** opens the chat; closing it discards the conversation. The
composer keeps the usual field behaviour.

| Context | Shortcut | Action |
| --- | --- | --- |
| Agent composer | Enter | Send the message. |
| Agent composer | Shift+Enter | Add a line without sending. |
| Agent transcript | Stop | Cancel the running turn; nothing from it is applied. |
| Agent changes | Undo | Revert the turn's edits as one step. |
| Agent header | − | Minimise to a pill; the conversation and a running turn continue. |
| Agent pill (minimised) | Click | Restore the window. |
| Menu → Agent while open | — | Minimise. Use the header's × to close and discard the conversation. |

## Timeline, scripts and other controls

| Context | Shortcut | Action |
| --- | --- | --- |
| Timeline cues | Ctrl/Cmd-click | Toggle a cue in the selection. |
| Timeline cues | Shift-click | Select the range from the anchor; Ctrl/Cmd+Shift-click adds the range. |
| Timeline cues | Ctrl/Cmd+A / C / V | Select all / copy / paste cues. |
| Timeline cues | Delete or Backspace | Delete selected cues. |
| Script source editor | Ctrl/Cmd+Enter | Compile the source. |
| Script source editor | Tab | Insert four spaces. |
| Event sheet condition or action | Enter on a focused row, or double-click | Open it for editing. |
| Ramp profile | Shift while dragging | Snap movement to 8 units. Escape cancels the drag. |
| Panel splitter, focused | Arrow keys | Resize by 16 pixels; Shift+arrow resizes by 48. Home or Enter resets the splitter. |
| Context menu | Up / Down, Home / End | Navigate menu items. |
| Context menu | Right / Left | Open a submenu / return to its parent. |
| Context menu | Enter or Space | Activate the focused item. |
| Context menu | Escape / Tab | Back out or close / close and move focus. |
| Asset picker search | Enter / Escape | Choose the first match / close the picker. |
| Asset picker search | Up / Down | Focus a result. Enter or Space on a result chooses it. |
| Node picker search | Enter / Down | Choose the first result / focus it. |
| Inline comment or name edit | Enter / Escape | Accept / cancel. Shift+Enter inserts a newline in multiline inline edits. |

## Playtest and exported game

Gameplay input can be changed by project events and game settings; these are
the default engine bindings, not guaranteed controls for every imported game.

| Shortcut | Default action |
| --- | --- |
| W/A/S/D | Move forward / strafe left / backward / strafe right. |
| Left / Right arrows | Turn. |
| Mouse movement / left button | Look / fire. |
| Space / E | Jump / use. |
| Left Shift / Caps Lock | Shift reverses the always-run setting while held; Caps Lock enables running. |
| 1-9 | Select weapon slots in the default engine scripts. |
| Tab | Toggle the HUD cursor in the default HUD scripts. |
| Escape | Pause while playing, or return from a menu; Escape also cancels a pending key rebind. |
| Exported game menu: Up / Down, Enter or Space | Navigate / activate a menu item. Left / Right changes supported settings. |

The in-editor play dialog and an exported game have separate menu handling;
the game's own options can rebind supported keys and mouse buttons. Menus release
the captured mouse; returning to gameplay attempts to capture it again. If the
browser refuses, click the game view to retry. Document fullscreen keeps Escape
available to the menu where the browser supports keyboard lock. In a window,
Chromium may consume Escape to release the mouse and refuse automatic recapture;
click the game view to capture it again.
