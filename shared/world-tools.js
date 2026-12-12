import { newId } from './project.js';
import { entityGroups, membersOf, groupEntities, ungroup } from './entity-groups.js';
import { LAYER_DEFAULTS, LAYER_BLEND_MODES } from './layer-settings.js';

export function selectedBounds(project, ids) {
  const entities = (project.map.entities || []).filter(entity => ids.includes(entity.id));
  if (!entities.length) return null;
  return {
    minX: Math.min(...entities.map(entity => entity.x || 0)),
    maxX: Math.max(...entities.map(entity => entity.x || 0)),
    minY: Math.min(...entities.map(entity => entity.y || 0)),
    maxY: Math.max(...entities.map(entity => entity.y || 0)),
  };
}

/**
 * The things a selection moves as.
 *
 * A grouped set — a scene instance above all — is one unit: aligning or flipping its members one
 * by one smeared them onto a single line and pulled the arrangement apart, which is the opposite
 * of what grouping is for. An object with no group is a unit of its own.
 */
function selectionUnits(project, ids) {
  const wanted = new Set(ids);
  const units = [], seenGroups = new Set();
  for (const entity of project.map.entities || []) {
    if (!wanted.has(entity.id)) continue;
    if (entity.groupId) {
      if (seenGroups.has(entity.groupId)) continue;
      seenGroups.add(entity.groupId);
      const members = membersOf(project, entity.groupId);
      if (members.length) { units.push({ members, bounds: selectedBounds(project, members.map(member => member.id)) }); continue; }
    }
    units.push({ members: [entity], bounds: selectedBounds(project, [entity.id]) });
  }
  return units;
}
const centreOf = (bounds, axis) => axis === 'x' ? (bounds.minX + bounds.maxX) / 2 : (bounds.minY + bounds.maxY) / 2;
function moveUnit(unit, dx, dy) {
  for (const member of unit.members) {
    member.x = (member.x || 0) + dx;
    member.y = (member.y || 0) + dy;
  }
}

export function alignWorldSelection(project, ids, mode) {
  if (!ids.length) throw new Error('Select objects before aligning');
  const bounds = selectedBounds(project, ids);
  if (!bounds) throw new Error('Select objects before aligning');
  for (const unit of selectionUnits(project, ids)) {
    const unitBounds = unit.bounds;
    if (mode === 'left') moveUnit(unit, bounds.minX - unitBounds.minX, 0);
    if (mode === 'right') moveUnit(unit, bounds.maxX - unitBounds.maxX, 0);
    if (mode === 'top') moveUnit(unit, 0, bounds.minY - unitBounds.minY);
    if (mode === 'bottom') moveUnit(unit, 0, bounds.maxY - unitBounds.maxY);
    if (mode === 'centerX') moveUnit(unit, (bounds.minX + bounds.maxX) / 2 - centreOf(unitBounds, 'x'), 0);
    if (mode === 'centerY') moveUnit(unit, 0, (bounds.minY + bounds.maxY) / 2 - centreOf(unitBounds, 'y'));
  }
}

export function distributeWorldSelection(project, ids, axis) {
  if (ids.length < 3) throw new Error('Select at least three objects to distribute');
  const units = selectionUnits(project, ids).sort((a, b) => centreOf(a.bounds, axis) - centreOf(b.bounds, axis));
  if (units.length < 3) throw new Error('Select at least three objects to distribute');
  const start = centreOf(units[0].bounds, axis), end = centreOf(units.at(-1).bounds, axis);
  for (let index = 0; index < units.length; index++) {
    const value = start + (end - start) * index / (units.length - 1);
    const delta = value - centreOf(units[index].bounds, axis);
    moveUnit(units[index], axis === 'x' ? delta : 0, axis === 'x' ? 0 : delta);
  }
}

export function flipWorldSelection(project, ids, axis) {
  if (!ids.length) throw new Error('Select objects before flipping');
  const bounds = selectedBounds(project, ids);
  if (!bounds) throw new Error('Select objects before flipping');
  const mirror = axis === 'x' ? bounds.minX + bounds.maxX : bounds.minY + bounds.maxY;
  for (const unit of selectionUnits(project, ids)) {
    for (const member of unit.members) {
      // A reflection moves each part to the other side of the selection's centre and turns it
      // round, which is what makes a mirrored instance look mirrored rather than rearranged.
      if (axis === 'x') member.x = mirror - (member.x || 0);
      else member.y = mirror - (member.y || 0);
      if (Number.isFinite(member.angle)) {
        const angle = axis === 'x' ? 180 - member.angle : -member.angle;
        member.angle = ((angle % 360) + 360) % 360;
      }
    }
  }
}

export function mergeWorldSectors(project, ids) {
  const wanted = new Set(ids);
  if (wanted.size < 2) throw new Error('Select at least two sectors to merge');
  const sectors = (project.map.sectors || []).filter(sector => wanted.has(sector.id));
  if (!sectors.length || sectors.some(sector => !wanted.has(sector.id))) throw new Error('Only sectors can be merged');
  const target = sectors[0];
  target.floorHeight = Math.max(...sectors.map(sector => sector.floorHeight || 0));
  target.ceilingHeight = Math.min(...sectors.map(sector => sector.ceilingHeight || 128));
  target.light = Math.round(sectors.reduce((sum, sector) => sum + (sector.light || 0), 0) / sectors.length);
  for (const wall of project.map.walls || []) {
    if (wanted.has(wall.right?.sectorId)) wall.right.sectorId = target.id;
    if (wanted.has(wall.left?.sectorId)) wall.left.sectorId = target.id;
  }
  project.map.sectors = project.map.sectors.filter(sector => !wanted.has(sector.id) || sector.id === target.id);
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return target.id;
}

export function hollowWorldRoom(project, { x, y, width, depth, thickness = 32 }) {
  if (width <= thickness * 2 || depth <= thickness * 2) throw new Error('Room is too small to hollow');
  const minX = x, minY = y, maxX = x + width, maxY = y + depth;
  const rooms = [
    { x: minX, y: minY, width, depth: thickness },
    { x: minX, y: maxY - thickness, width, depth: thickness },
    { x: minX, y: minY + thickness, width: thickness, depth: depth - thickness * 2 },
    { x: maxX - thickness, y: minY + thickness, width: thickness, depth: depth - thickness * 2 },
  ];
  for (const room of rooms) {
    const first = project.map.vertices.length;
    const vertices = [
      { id: newId('v'), x: room.x, y: room.y },
      { id: newId('v'), x: room.x + room.width, y: room.y },
      { id: newId('v'), x: room.x + room.width, y: room.y + room.depth },
      { id: newId('v'), x: room.x, y: room.y + room.depth },
    ];
    project.map.vertices.push(...vertices);
    const sectorId = newId('sector');
    project.map.sectors.push({ id: sectorId, floorHeight: 0, ceilingHeight: 128, light: 208, sky: false });
    project.map.walls.push(...vertices.map((vertex, index) => ({
      id: newId('w'), a: vertex.id, b: vertices[(index + 1) % 4].id,
      color: '#597b9a', height: 128, solid: true,
      right: { sectorId, offsetX: 0, offsetY: 0 },
    })));
  }
  project.map.worldRevision = (project.map.worldRevision || 0) + 1;
  return rooms.length;
}


export function lockWorldEntities(project, ids) {
  project.worldLockedEntityIds = [...new Set([...(project.worldLockedEntityIds || []), ...ids])];
}

export function unlockWorldEntities(project, ids) {
  const wanted = new Set(ids);
  project.worldLockedEntityIds = (project.worldLockedEntityIds || []).filter(id => !wanted.has(id));
}

export { LAYER_DEFAULTS, LAYER_BLEND_MODES } from './layer-settings.js';

const clampNumber = (value, low, high, fallback) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, number));
};

export function worldLayers(project) {
  project.worldLayers ||= [{ id: 'default', name: 'World', visible: true, locked: false }];
  return project.worldLayers;
}

/**
 * What a layer does to its members when it is drawn.
 *
 * `parallax` is the manual's: 1 moves with the world, 0 stays put while the camera moves, and
 * anything between is a depth cue.
 *
 * The offset is what keeps a member of the layer in place *in view*, and a member is drawn at its
 * authored position plus this offset. A thing drawn at world `W` appears at `W - camera`, so for
 * the appearance to change by only `parallax` of the camera's travel the world position has to
 * carry the rest: `W = authored + (1 - parallax) × camera`. A parallax of 0 therefore follows the
 * camera exactly, which is what a HUD does, and 1 adds nothing, which is the world.
 *
 * The sign matters more than it looks: with `-(1 - parallax)` a 0.5 background would appear to
 * move half again *faster* than the world instead of half as fast, and the layer would rush past
 * the foreground.
 *
 * A **UI layer** (`ui: true`) is the same idea taken to the end: its members sit in front of the
 * camera at a fixed screen position, so a 2D scene can be laid over the 3D view as an interface —
 * a menu drawn in the sheet's own objects rather than in the HUD's DOM.
 */
export function layerTransform(layer, camera = { x: 0, y: 0, z: 0 }, item = null) {
  const settings = { ...LAYER_DEFAULTS, ...(layer || {}) };
  const parallaxX = clampNumber(settings.parallaxX, 0, 4, 1);
  const parallaxY = clampNumber(settings.parallaxY, 0, 4, 1);
  const elevation = clampNumber(settings.elevation, -32768, 32768, 0);
  const opacity = clampNumber(settings.opacity, 0, 1, 1);
  // A layer can also be scrolled by hand, which is how a background is nudged into place.
  const scrollX = clampNumber(settings.scrollX, -65536, 65536, 0);
  const scrollY = clampNumber(settings.scrollY, -65536, 65536, 0);
  const scale = clampNumber(settings.scale, 0.05, 16, 1);
  const blend = LAYER_BLEND_MODES.includes(settings.blend) ? settings.blend : 'normal';
  // A layer's own zoom grows its members about the level's origin: the position is scaled as well
  // as the size, so a zoomed background keeps the arrangement it was authored in.
  const zoomX = (Number(item?.x) || 0) * (scale - 1), zoomY = (Number(item?.y) || 0) * (scale - 1);
  const camX = Number(camera?.x) || 0, camY = Number(camera?.y) || 0, camZ = Number(camera?.z) || 0;
  if (settings.ui) {
    // Screen-locked: the member keeps its place in view while the camera moves, and sits in
    // front of everything else along the camera's own axis.
    return { dx: camX + scrollX, dy: camY + scrollY, dz: camZ + elevation, opacity, onTop: true, scale, blend };
  }
  // `+ 0` turns -0 into 0: a still layer and a moving one must compare equal when the camera has
  // not moved, and -0 makes that comparison a surprise for anyone reading the numbers.
  return { dx: (1 - parallaxX) * camX + scrollX + zoomX + 0, dy: (1 - parallaxY) * camY + scrollY + zoomY + 0,
    dz: elevation, opacity, onTop: false, scale, blend };
}

/** The transform for an object, from the layer it belongs to. */
export function transformFor(project, item, camera) {
  const layers = project.worldLayers;
  if (!layers?.length) return null;
  const layer = layers.find(entry => entry.id === (item?.worldLayerId || 'default'));
  if (!layer) return null;
  const touched = layer.parallaxX !== undefined || layer.parallaxY !== undefined || layer.elevation
    || layer.opacity !== undefined || layer.scrollX || layer.scrollY || layer.ui
    || layer.scale !== undefined || (layer.blend !== undefined && layer.blend !== 'normal');
  return touched ? layerTransform(layer, camera) : null;
}

export function createWorldLayer(project, name) {
  const layers = worldLayers(project);
  if (layers.length >= 64) throw new Error('A world can contain at most 64 layers');
  const base = (name || `Layer ${layers.length}`).trim().slice(0, 100);
  const id = `layer_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const layer = { id, name: base || 'Layer', visible: true, locked: false };
  layers.push(layer);
  return layer;
}

export function setWorldLayer(project, id, patch) {
  const layer = worldLayers(project).find(item => item.id === id);
  if (!layer) throw new Error('That world layer no longer exists');
  if (patch.name !== undefined) layer.name = String(patch.name).trim().slice(0, 100) || layer.name;
  if (patch.visible !== undefined) layer.visible = Boolean(patch.visible);
  if (patch.locked !== undefined) layer.locked = Boolean(patch.locked);
  // How the layer is drawn: the manual's parallax pair, its depth above the floor, its opacity,
  // and whether it is an interface layer laid over the 3D view.
  if (patch.parallaxX !== undefined) layer.parallaxX = clampNumber(patch.parallaxX, 0, 4, 1);
  if (patch.parallaxY !== undefined) layer.parallaxY = clampNumber(patch.parallaxY, 0, 4, 1);
  if (patch.elevation !== undefined) layer.elevation = clampNumber(patch.elevation, -32768, 32768, 0);
  if (patch.opacity !== undefined) layer.opacity = clampNumber(patch.opacity, 0, 1, 1);
  if (patch.scrollX !== undefined) layer.scrollX = clampNumber(patch.scrollX, -65536, 65536, 0);
  if (patch.scrollY !== undefined) layer.scrollY = clampNumber(patch.scrollY, -65536, 65536, 0);
  if (patch.scale !== undefined) layer.scale = clampNumber(patch.scale, 0.05, 16, 1);
  if (patch.blend !== undefined) layer.blend = LAYER_BLEND_MODES.includes(patch.blend) ? patch.blend : 'normal';
  if (patch.ui !== undefined) layer.ui = Boolean(patch.ui);
  if (patch.delete && id !== 'default') project.worldLayers = worldLayers(project).filter(item => item.id !== id);
  return layer;
}

export function assignWorldLayer(project, ids, layerId) {
  if (!worldLayers(project).some(layer => layer.id === layerId)) throw new Error('Unknown world layer');
  const wanted = new Set(ids);
  for (const entity of project.map.entities || []) if (wanted.has(entity.id)) entity.worldLayerId = layerId;
  for (const wall of project.map.walls || []) if (wanted.has(wall.id)) wall.worldLayerId = layerId;
  for (const sector of project.map.sectors || []) if (wanted.has(sector.id)) sector.worldLayerId = layerId;
}
