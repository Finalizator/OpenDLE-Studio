# World editing: rooms, brushes and meshes

The layout editor builds and edits sectors, rooms, materials, lighting and objects in
2D and 3D. Brush work happens in four modes — **Object (1)**, **Face (2)**,
**Corner (3)** and **Edge (4)** — whose tools live in the brush inspector and the
viewport context menu. Pointer and key bindings are listed in the
[shortcut reference](./shortcuts.md#brush-component-modes-and-tools).

## Selecting

- Ctrl/Cmd-click or Shift-click toggles brushes and brush faces in the selection.
- Ctrl/Cmd-drag draws a 2D or 3D selection box; Shift-drag or Ctrl/Cmd+Shift-drag adds
  its result to the existing selection. The box previews its selection while dragging,
  and Escape restores the previous selection.
- The 2D box intersects projected brush faces; the 3D box uses projected bounds.
- Face, edge and corner boxes affect only the brushes that were selected when the box
  began.
- In Edge and Corner modes, Ctrl/Cmd-click, Shift-click or a marquee selects components
  for group movement in 2D, 3D or the inspector. Clicking a brush face picks its nearest
  edge or corner, and switching between modes preserves corresponding selections where
  possible.
- Ctrl/Cmd+A toggles all brushes, or all faces, edges or corners of the selected
  brushes; Ctrl/Cmd+I inverts that selection.
- Ctrl/Cmd-click or Shift-click sector surfaces to select several. Their floor or
  ceiling heights then move together in 3D and in the inspector, retaining their
  relative heights. Other sector properties edit only the primary sector.

## Moving and snapping

Selected faces move together along their respective normals, and selected edges and
corners have 3D axis arrows for constrained movement. Alt bypasses grid snapping, and
numeric coordinates in the inspector allow precise positioning. Escape cancels a 2D
drag before it is committed.

Edge mode draws the edited brushes' edges through other geometry, so an edge that is
occluded by the room can still be picked.

## Brushes and hollowing

Brushes start as convex solids. **Hollow** replaces a convex brush with separate convex
wall brushes, selected together so they can be moved as a group; the individual walls
can then be edited on their own.

## Face tools

- **Shift+E — extrude** selected faces outward by a specified distance as new convex
  brushes; their caps remain selected. The extrusion controls amend the distance and
  direction, and even extend the result live, as a single undo step. Directions must
  point outward from every selected face, and undo restores the geometry and the
  selection together.
- **Shift+I — inset** selected faces, which requires planar convex faces.
- **Shift+R — loop cut** the selected edge along triangle and quad strips.
- **Shift+F — create face** from at least three planar corners to close a boundary;
  three corners of an existing quad split it instead.
- **Invert selected faces** reverses their normals while preserving texture placement.

The inset and loop offset controls update live in one undo step.

## Surface meshes

Deleting faces, edges or corners converts the brush to an editable surface mesh:
deleting an edge removes its adjacent faces, and deleting a corner removes it from each
face. Open boundaries remain open in rendering and collision.

Surface meshes can be concave and edited in 2D and 3D, but solid clipping, hollowing,
CSG and water volumes still require convex brushes. Before conversion, partial edge and
corner edits are limited to 40 corners per brush and are refused if they would merge
corners, put one inside the solid, remove a selected edge, or exceed 64 faces.

## Mesh knife

Select a planar face and choose **Mesh knife**, then click free points or snap to its
corners and edges in 3D and press Enter. Escape cancels, Backspace removes the last
point, and switching tools applies a valid path; each cut is one undo step.

- An open path can end inside the face, triangulating it around the cut.
- Clicking the first point closes an interior loop, whose new face can be deleted to
  make a window.
- Paths can cross adjacent faces when a point is placed on each shared edge or corner,
  and must visit each planar face at most once.
- Shift snaps edge points to quarters or the face center; Ctrl/Cmd snaps free points to
  the assigned texture's pixel grid.
- Alternatively, split a face between two selected non-adjacent corners or edge
  midpoints.

## Solid scissors

The brush inspector and context menu also offer **Knife: split with a line**: click two
points in a 2D view, then press Enter to split the solid into two brushes, or Escape to
cancel. Points follow the grid, and Alt bypasses snapping. This solid-plane knife is
separate from the selected-component mesh knife.

## Openings and tunnels in Doom walls

In the 3D **Cut** tool, choose **Draw wall shape**, click an outline on a Doom wall and
press Enter, or click the first corner, to select it.

- **Delete** the selected shape to open the wall.
- Enter a depth and choose **Extrude selected wall shape** to create a perpendicular
  passage. Extrusion ends at the requested depth as a capped tunnel, or connects to a
  parallel room wall there; obstructed or overlapping paths are rejected.
- Arbitrary-shaped tunnels cannot connect across multiple far-wall segments.
- Selecting a wall outlines its remaining surface around the openings, and a portal's
  upper or lower band is highlighted where it was clicked.
- Alt bypasses grid snapping while placing points.

## See also

- [Shortcut reference](./shortcuts.md) — keys and pointer buttons for every context.
- [Node editor](./node-editor.md) — objects, terminals and doors.
- [Visual scripting](./visual-scripting.md) — attaching gameplay to what you build.
