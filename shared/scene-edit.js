import { sectorAt, sectorGeometry } from './sectors.js';
import { axisField } from './gizmo-math.js';
import { entityOrigin, modelPivotOffset } from './entity-visuals.js';
import { layoutSelection, sceneInstanceOf } from './entity-groups.js';
import { transformSceneNodes } from './scene-nodes.js';
import { translateJoints } from './joints.js';

const wrapAngle = value => ((value % 360) + 540) % 360 - 180;

/**
 * The waypoint a `pathPoint` selection names, and the path it belongs to.
 *
 * A waypoint is not in `map.entities` or anywhere else the drag code already looks, so it is
 * resolved by path id first: two paths may each have a point with the same id after a copy,
 * and only the pair identifies one.
 */
function waypointOf(project, selection) {
  const path = (project.paths || []).find(item => item.id === selection.pathId);
  return { path, point: path?.points.find(point => point.id === selection.id) };
}

/**
 * The sizes a volume may be resized to, clamped so a zone cannot be inverted or made invisible.
 * Eight units is half the player's width: anything smaller could never be stood in.
 */
const MIN_AREA_SIZE = 8;
/** Upper bound for one side of a volume: past this a slipped drag is not a room any more. */
const MAX_AREA_SIZE = 16384;
const sizeOf = value => Math.min(MAX_AREA_SIZE, Math.max(MIN_AREA_SIZE, Math.round(Number(value) || MIN_AREA_SIZE)));

/**
 * Resizes the volume of an object that has one.
 *
 * `form` sets one side at a time — dragging the +x bar moves that face and leaves the opposite
 * one where it is, which is how a mapper "forms" a room-shaped zone rather than scaling it about
 * its middle. `scale` grows all three together, and for a zone both act on the area, because the
 * area *is* the object: scaling a zone's sprite scale would change nothing anyone can see.
 */
function resizeVolume(item, mode, delta) {
  if (!item.area) throw new Error('This object has no volume; Form and Scale need a zone or an interaction area');
  const area = { ...item.area };
  if (mode === 'form' && delta.sizes) {
    for (const key of ['width', 'depth', 'height', 'radius']) {
      if (delta.sizes[key] === undefined) continue;
      area[key] = sizeOf(delta.sizes[key]);
    }
    // A round volume is drawn, tested and collided by its radius, so forming its width has to move
    // the radius as well — otherwise the 3D grip reported a new size and nothing changed. The 2D
    // grip and the layout scale path both derive it this way.
    const round = area.shape && area.shape !== 'box';
    if (round && delta.sizes.width !== undefined) {
      area.radius = sizeOf((delta.sizes.width || 0) / 2);
      if (area.shape === 'sphere' || area.shape === 'ball') {
        area.height = area.radius * 2;
        if (delta.sizes.depth === undefined) area.depth = area.radius * 2;
      }
      if (area.shape === 'capsule') area.height = Math.max(area.height || 0, area.radius * 2);
    }
    item.area = area;
    return true;
  }
  if (mode === 'scale' && Number.isFinite(Number(delta.scale))) {
    const factor = Number(delta.scale);
    for (const key of ['width', 'depth', 'height', 'radius']) area[key] = sizeOf((area[key] || MIN_AREA_SIZE) * factor);
    if (area.shape === 'sphere') area.height = area.radius * 2;
    item.area = area;
    return true;
  }
  return false;
}

/**
 * Where a volume's middle sits on one axis, and how long its side is.
 *
 * Sideways an object's own position *is* the middle of its volume; vertically that position is the
 * floor, so the middle is half a side above the elevation. That is why a one-sided drag has to put
 * its result back differently on each axis.
 *
 * Anything that is not an object with a volume — a wall, a sector, a waypoint — gets a neutral
 * answer instead of an exception: the same pointer handler starts every transform drag, and a wall
 * arrow used to stop being draggable because this looked the wall up among the objects.
 */
export function volumeAxis(project, id, axis) {
  const entity = project.map.entities.find(item => item.id === id);
  // A round volume is sized by its radius, not by the width/depth box it was imported with:
  // `areaVolume` draws and tests `max(radius, height/2)`, so reading the stored `width` started the
  // drag from a fraction of the volume and the first pointer move shrank a 200-radius sphere to 48.
  const area = entity?.area;
  const round = area && area.shape && area.shape !== 'box';
  const size = round
    ? (axis === 'y'
      ? Math.max(Number(area.radius) || 0, (Number(area.height) || 0) / 2) * 2
      : (Number(area.radius) || 0) * 2) || 128
    : Number(entity?.area?.[axisField(axis)]) || 128;
  if (!entity) return { centre: 0, size };
  if (axis === 'x') return { centre: Number(entity.x) || 0, size };
  if (axis === 'z') return { centre: Number(entity.y) || 0, size };
  const floor = sectorAt(sectorGeometry(project), entity.x, entity.y)?.floorHeight || 0;
  return { centre: entityOrigin(entity, floor)[1] + size / 2, size };
}

/** Yaw plus the model tilt a rotate drag asked for; a zero tilt is removed. */
function applyRotation(item, origin, delta) {
  if (delta.angle !== undefined) item.angle = (origin.angle || 0) + delta.angle;
  const pitch = (Number(origin.modelTilt?.pitch) || 0) + (Number(delta.pitch) || 0);
  const roll = (Number(origin.modelTilt?.roll) || 0) + (Number(delta.roll) || 0);
  if (pitch || roll) item.modelTilt = { pitch: wrapAngle(pitch), roll: wrapAngle(roll) };
  else delete item.modelTilt;
}

function scaleVisual(item, origin, factor) {
  if (item.type === 'player') throw new Error('The player capsule has a fixed size');
  const key = item.modelAsset ? 'modelScale' : 'spriteScale';
  item[key] = Math.max(item.modelAsset ? .001 : .05, Math.min(item.modelAsset ? 4096 : 16,
    (origin[key] ?? (item.modelAsset ? 32 : 1)) * factor));
}

export function scaleVisualAtPivot(project, item, origin, factor, pivotOffset) {
  const initialScale = origin.modelScale ?? 32;
  const initialX = origin.x, initialY = origin.y;
  const oldFloor = sectorAt(sectorGeometry(project), initialX, initialY)?.floorHeight || 0;
  const initialHeight = entityOrigin(origin, oldFloor)[1];
  scaleVisual(item, origin, factor);
  if (!origin.modelAsset || !pivotOffset) return;
  const actualFactor = item.modelScale / initialScale;
  const height = initialHeight + pivotOffset.z * (1 - actualFactor);
  item.x = initialX + pivotOffset.x * (1 - actualFactor);
  item.y = initialY + pivotOffset.y * (1 - actualFactor);
  const newFloor = sectorAt(sectorGeometry(project), item.x, item.y)?.floorHeight || 0;
  item.elevation = height - newFloor;
  if (origin.z !== undefined) item.z = height;
}

export function placeModelAtBase(project, item, bounds, point) {
  const offset = modelPivotOffset(item, bounds, 'base');
  if (!offset) return false;
  item.x = point.x - offset.x;
  item.y = point.y - offset.y;
  const height = point.z - offset.z;
  const floor = sectorAt(sectorGeometry(project), item.x, item.y)?.floorHeight || 0;
  item.elevation = height - floor;
  if (item.z !== undefined) item.z = height;
  return true;
}

export function transformSelection(project, selection, mode, delta, grid) {
  selection = layoutSelection(project, selection);
  if (selection?.kind === 'entity' && ([selection.id, ...(selection.group || [])].some(id => sceneInstanceOf(project, id))
    || ['rotate', 'scale'].includes(mode) && selection.group?.length > 1)) {
    return dragSelection(project, structuredClone(project), selection, mode, delta, grid);
  }
  const snap = value => grid > 0 ? Math.round(value / grid) * grid : value;
  if (selection.kind === 'entity' && mode === 'move') {
    const baseline = { ...project, map: { ...project.map, entities: project.map.entities.map(entity => ({ ...entity })) } };
    return dragSelection(project, baseline, selection, mode, delta, grid);
  }
  if (selection.kind === 'pathPoint') {
    if (mode !== 'move') throw new Error('Rotation and scale apply to objects only');
    const { point } = waypointOf(project, selection);
    if (!point) throw new Error('Selected waypoint no longer exists');
    if (delta.x) point.x = snap(point.x + delta.x);
    if (delta.y) point.y = snap(point.y + delta.y);
    if (delta.z) point.z = snap((point.z || 0) + delta.z);
    return;
  }
  if (selection.kind === 'path') {
    return dragSelection(project, { paths: structuredClone(project.paths || []) }, selection, mode, delta, grid);
  }
  if (selection.kind === 'sector') {
    const baseline = { map: { sectors: structuredClone(project.map.sectors || []) } };
    return dragSelection(project, baseline, selection, mode, delta, grid);
  }
  const collections = { entity: 'entities', vertex: 'vertices', wall: 'walls', sector: 'sectors' };
  const item = project.map[collections[selection.kind]]?.find(item => item.id === selection.id);
  if (!item) throw new Error('Selected scene element no longer exists');
  if (mode !== 'move' && selection.kind !== 'entity') throw new Error('Rotation and scale apply to objects only');
  if (mode === 'rotate') { applyRotation(item, item, delta); return; }
  if (item.area && resizeVolume(item, mode, delta)) {
    // The same one-sided rule as a live drag: the middle follows the face that moved.
    if (delta.offset) {
      item.x = snap(item.x + (Number(delta.offset.x) || 0));
      item.y = snap(item.y + (Number(delta.offset.y) || 0));
      item.elevation = snap((item.elevation || 0) + (Number(delta.offset.z) || 0));
    }
    return;
  }
  if (mode === 'form') throw new Error('Form applies to a zone or an object with an interaction area');
  if (mode === 'scale') {
    scaleVisualAtPivot(project, item, item, delta.scale, delta.pivotOffset);
    return;
  }
  if (selection.kind === 'wall') {
    for (const vertex of project.map.vertices.filter(vertex => vertex.id === item.a || vertex.id === item.b)) {
      if (delta.x) vertex.x = snap(vertex.x + delta.x);
      if (delta.y) vertex.y = snap(vertex.y + delta.y);
    }
  } else {
    if (delta.x) item.x = snap(item.x + delta.x);
    if (delta.y) item.y = snap(item.y + delta.y);
  }
}

/**
 * Carries the rest of a multi-selection along with the object that was dragged.
 *
 * The set travels by the same *shift*, not by its own snapped positions: snapping each member
 * separately would pull them together or apart by up to half a grid step on every drag, and the
 * arrangement between them is the whole point of selecting them together.
 *
 * Positions come from the *baseline*, never from the object's current place: a live drag re-runs
 * this on every pointer move, and the draft it runs on already holds the previous frame's move.
 * Adding to that compounded the shift frame after frame, which is how a member of the set shot
 * off into the distance while the object in hand moved sensibly.
 */
function moveGroupBy(project, baseline, selection, shift) {
  const group = Array.isArray(selection.group) ? selection.group : [];
  if (group.length < 2) return;
  const oldSectors = sectorGeometry(baseline), newSectors = sectorGeometry(project);
  for (const id of group) {
    if (id === selection.id) continue;
    const entity = project.map.entities.find(candidate => candidate.id === id);
    const base = baseline?.map?.entities?.find(candidate => candidate.id === id);
    if (!entity || !base) continue;
    entity.x = base.x + shift.x;
    entity.y = base.y + shift.y;
    const oldFloor = sectorAt(oldSectors, base.x, base.y)?.floorHeight || 0;
    const newFloor = sectorAt(newSectors, entity.x, entity.y)?.floorHeight || 0;
    const height = entityOrigin(base, oldFloor)[1] + shift.z;
    entity.elevation = height - newFloor;
    if (base.z !== undefined) entity.z = height;
  }
}

/**
 * Applies an in-progress drag to `project` using absolute values measured from
 * the `baseline` snapshot taken when the drag started. Interactive dragging
 * re-runs this on every pointer move, so it must be idempotent: deltas are
 * solved against the baseline instead of the previous frame, which keeps grid
 * snapping stable (repeated sub-grid increments would otherwise never move).
 */
export function dragSelection(project, baseline, selection, mode, delta, grid) {
  selection = layoutSelection(baseline, selection);
  const sceneInstance = selection?.kind === 'entity'
    && [selection.id, ...(selection.group || [])].some(id => sceneInstanceOf(baseline, id));
  if (selection?.kind === 'entity' && (sceneInstance
    || ['rotate', 'scale'].includes(mode) && selection.group?.length > 1)) {
    if (mode === 'form') throw new Error('Edit individual scene geometry in the scene editor, not in the layout');
    const ids = new Set([selection.id, ...(selection.group || [])]);
    const oldSectors = sectorGeometry(baseline), newSectors = sectorGeometry(project);
    // The branch transformer uses absolute scene coordinates. Give it world heights so
    // crossing a sector step cannot pull a terminal away from its chassis.
    const before = { entities: baseline.map.entities.filter(entity => ids.has(entity.id)).map(entity => ({
      ...structuredClone(entity), parentId: entity.id === selection.id ? undefined : selection.id,
      z: entityOrigin(entity, sectorAt(oldSectors, entity.x, entity.y)?.floorHeight || 0)[1],
    })), joints: structuredClone(baseline.map.joints || []) };
    const draft = structuredClone(before);
    if (mode === 'scale' && before.entities.some(entity => entity.type === 'player'))
      throw new Error('The player capsule has a fixed size');
    const rotation = delta.pitch ? { axis: 'x', angle: delta.pitch } : delta.roll ? { axis: 'y', angle: delta.roll }
      : { axis: 'z', angle: delta.angle };
    transformSceneNodes(draft, before, selection.id, mode, mode === 'rotate' ? rotation : delta, grid);
    for (const transformed of draft.entities) {
      const entity = project.map.entities.find(item => item.id === transformed.id);
      const original = baseline.map.entities.find(item => item.id === transformed.id);
      const floor = sectorAt(newSectors, transformed.x, transformed.y)?.floorHeight || 0;
      const { parentId, z, ...properties } = transformed;
      Object.assign(entity, mode === 'scale' && !sceneInstance
        ? { x: transformed.x, y: transformed.y } : properties, { elevation: z - floor });
      if (mode === 'scale' && !sceneInstance) {
        if (original.area) {
          entity.area = { ...original.area };
          resizeVolume(entity, mode, delta);
        } else scaleVisual(entity, original, delta.scale);
      }
      if (original.z !== undefined) entity.z = z;
    }
    if (baseline.map.joints?.length) project.map.joints = draft.joints;
    return;
  }
  const snap = value => grid > 0 ? Math.round(value / grid) * grid : value;
  if (selection.kind === 'pathPoint') {
    if (mode !== 'move') throw new Error('Rotation and scale apply to objects only');
    const { point } = waypointOf(project, selection);
    const origin = waypointOf(baseline, selection).point;
    if (!point) throw new Error('Selected waypoint no longer exists');
    if (!origin) throw new Error('The drag started from a project state that no longer exists');
    point.x = delta.x ? snap(origin.x + delta.x) : origin.x;
    point.y = delta.y ? snap(origin.y + delta.y) : origin.y;
    // Height has no floor to stand on: a waypoint is wherever the route needs it, so a drag
    // that never touched the vertical handle leaves it exactly where it was.
    point.z = delta.z ? snap((origin.z || 0) + delta.z) : (origin.z || 0);
    return;
  }
  if (selection.kind === 'path') {
    if (mode !== 'move') throw new Error('A route is turned and resized through its waypoints');
    const path = (project.paths || []).find(entry => entry.id === selection.id);
    const origin = (baseline?.paths || []).find(entry => entry.id === selection.id);
    if (!path) throw new Error('Selected route no longer exists');
    if (!origin) throw new Error('The drag started from a project state that no longer exists');
    // The whole route moves as one: the *shift* is snapped, not each waypoint, or a route whose
    // points sit off the grid would be reshaped every time it was moved.
    const shift = { x: delta.x ? snap(delta.x) : 0, y: delta.y ? snap(delta.y) : 0, z: delta.z ? snap(delta.z) : 0 };
    path.points = origin.points.map(point => ({ ...point,
      x: point.x + shift.x, y: point.y + shift.y, z: (point.z || 0) + shift.z }));
    // The rest of a route set travels with it, from the baseline like everything else here.
    const group = Array.isArray(selection.group) ? selection.group : [];
    for (const id of group.length > 1 ? group : []) {
      if (id === selection.id) continue;
      const other = (project.paths || []).find(entry => entry.id === id);
      const base = (baseline?.paths || []).find(entry => entry.id === id);
      if (!other || !base) continue;
      other.points = base.points.map(point => ({ ...point,
        x: point.x + shift.x, y: point.y + shift.y, z: (point.z || 0) + shift.z }));
    }
    return;
  }
  const collections = { entity: 'entities', vertex: 'vertices', wall: 'walls', sector: 'sectors' };
  const collection = collections[selection.kind];
  const item = project.map[collection]?.find(item => item.id === selection.id);
  const origin = baseline?.map?.[collection]?.find(item => item.id === selection.id);
  if (!item) throw new Error('Selected scene element no longer exists');
  if (!origin) throw new Error('The drag started from a project state that no longer exists');
  if (mode !== 'move' && selection.kind !== 'entity') throw new Error('Rotation and scale apply to objects only');
  if (mode === 'rotate') { applyRotation(item, origin, delta); return; }
  // A volume is resized from the baseline the drag started from, so a re-run per frame lands on
  // the same size instead of compounding.
  if (origin.area && (mode === 'form' || mode === 'scale')) {
    item.area = { ...origin.area };
    // One face dragged on its own takes the middle with it, so the opposite face stays where it
    // is; `offset` is how far the middle travels, in map units.
    // Applied exactly, never snapped: the drag snapped the *face* it was given, so rounding the
    // middle again would move the face that is supposed to be held still.
    const offset = delta.offset;
    const moveWith = () => {
      if (!offset) return;
      item.x = Math.round(origin.x + (Number(offset.x) || 0));
      item.y = Math.round(origin.y + (Number(offset.y) || 0));
      const oldFloor = sectorAt(sectorGeometry(baseline), origin.x, origin.y)?.floorHeight || 0;
      const newFloor = sectorAt(sectorGeometry(project), item.x, item.y)?.floorHeight || 0;
      const height = Math.round(entityOrigin(origin, oldFloor)[1] + (Number(offset.z) || 0));
      item.elevation = height - newFloor;
      if (origin.z !== undefined) item.z = height;
    };
    if (mode === 'scale' && Number.isFinite(Number(delta.scale))) {
      // The scale is relative to the size the drag started at, which is what makes it absolute.
      const factor = Number(delta.scale);
      const area = { ...origin.area };
      for (const key of ['width', 'depth', 'height', 'radius']) area[key] = sizeOf((origin.area[key] || MIN_AREA_SIZE) * factor);
      if (area.shape === 'sphere') area.height = area.radius * 2;
      item.area = area;
      moveWith();
      return;
    }
    if (resizeVolume(item, mode, delta)) { moveWith(); return; }
  }
  if (mode === 'form') throw new Error('Form applies to a zone or an object with an interaction area');
  if (mode === 'scale') {
    scaleVisualAtPivot(project, item, origin, delta.scale, delta.pivotOffset);
    return;
  }
  if (selection.kind === 'sector') {
    const key = selection.surface || 'floorHeight';
    if (!['floorHeight', 'ceilingHeight'].includes(key) || !Number.isFinite(delta.z))
      throw new Error('Invalid sector surface movement');
    const shift = snap(origin[key] + delta.z) - origin[key];
    const targets = [...new Set([selection.id, ...(selection.group || [])])].map(id => {
      const target = project.map.sectors.find(sector => sector.id === id);
      const source = baseline.map.sectors.find(sector => sector.id === id);
      if (!target || !source || !Number.isFinite(source[key])) throw new Error('A selected sector no longer exists');
      return { target, height: source[key] + shift };
    });
    for (const { target, height } of targets) target[key] = height;
    return;
  }
  if (selection.kind === 'wall') {
    for (const id of [origin.a, origin.b]) {
      const vertex = project.map.vertices.find(vertex => vertex.id === id);
      const base = baseline.map.vertices.find(vertex => vertex.id === id);
      if (!vertex || !base) continue;
      vertex.x = delta.x ? snap(base.x + delta.x) : base.x;
      vertex.y = delta.y ? snap(base.y + delta.y) : base.y;
    }
    return;
  }
  item.x = delta.x ? snap(origin.x + delta.x) : origin.x;
  item.y = delta.y ? snap(origin.y + delta.y) : origin.y;
  if (selection.kind === 'entity') {
    const baselineSectors = sectorGeometry(baseline);
    const oldFloor = sectorAt(baselineSectors, origin.x, origin.y)?.floorHeight || 0;
    const newFloor = sectorAt(sectorGeometry(project), item.x, item.y)?.floorHeight || 0;
    const elevation = entityOrigin(origin, oldFloor)[1] - newFloor;
    item.elevation = delta.z ? snap(elevation + delta.z) : elevation;
    if (origin.z !== undefined) item.z = newFloor + item.elevation;
    const shift = { x: item.x - origin.x, y: item.y - origin.y,
      z: entityOrigin(item, newFloor)[1] - entityOrigin(origin, oldFloor)[1] };
    moveGroupBy(project, baseline, selection, shift);
    // The set moves by one shift, so its joints do too. Rotation and scaling go through
    // `transformSceneNodes`, which derives the anchors from the pivot; a move is a translation.
    translateJoints(project.map.joints, baseline?.map?.joints,
      [selection.id, ...(selection.group || [])], shift);
  }
}
