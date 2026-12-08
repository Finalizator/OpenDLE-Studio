// Scenes are reusable object groups: a scene holds objects (models, sprites, lights,
// physics, interaction areas) plus the events that script them, so it can be dropped
// into a map as one thing. Instances are copies, exactly like the rest of the editor
// data. A placed copy keeps one editor-only group so its parts cannot be moved apart.
import { MAX_JOINTS, newJointId, pruneJoints, remapJoint, jointWithin, transformJoint } from './joints.js';
import { stripEntityReferences, commandTargets, REFERENCE_FIELDS, rewriteEntityReferences } from './references.js';
import { bakePathRamp } from './paths.js';
import { createSceneInstanceGroup } from './entity-groups.js';
import { isExpression, parseExpression, rewriteExpressionObjects } from './expressions.js';

export const MAX_SCENES = 64;
export const MAX_SCENE_ENTITIES = 128;
export const MAX_SCENE_EVENTS = 256;
const ID_LIMIT = 80;

/** Scene identifiers follow the project's `<kind>_<random>` shape. */
export function newSceneId() {
  return `scene_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

const round = value => { const rounded = Math.round(value); return rounded === 0 ? 0 : rounded; };

function rotate(x, y, degrees) {
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export function sceneBounds(scene) {
  const entities = scene?.entities || [];
  if (!entities.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const xs = entities.map(entity => entity.x), ys = entities.map(entity => entity.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

export function sceneOrigin(scene) {
  if (Number.isFinite(scene?.origin?.x) && Number.isFinite(scene?.origin?.y)) return { x: scene.origin.x, y: scene.origin.y };
  const bounds = sceneBounds(scene);
  return { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
}

const ENTITY_REFERENCE_FIELDS = new Set(['ownerId', 'targetId', ...REFERENCE_FIELDS]);

/** Rewrites entity reference fields and expression targets, never literal script data. */
export function remapReferences(value, mapping, depth = 0) {
  if (isExpression(value)) return rewriteExpressionObjects(value, mapping);
  if (depth > 12 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(child => remapReferences(child, mapping, depth + 1));
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] = ENTITY_REFERENCE_FIELDS.has(key) && mapping.has(child)
      ? mapping.get(child) : remapReferences(child, mapping, depth + 1);
  }
  return result;
}

/** Includes unowned connections only when their named objects are all carried by this selection. */
export function sceneEventsForEntities(events, ids) {
  const selected = new Set();
  return events.filter(event => {
    const targets = [event.condition, ...(event.conditions || []), ...(event.actions || [])]
      .flatMap(sceneEventTargets).map(target => target.id);
    const included = event.ownerId ? ids.has(event.ownerId)
      : !event.forEachType && targets.every(id => ids.has(id)) && (targets.length > 0 || selected.has(event.parentId));
    if (!included || event.parentId && !selected.has(event.parentId)) return false;
    selected.add(event.id);
    return true;
  });
}

export function sceneEventTargets(command) {
  const targets = commandTargets(command).filter(target => !isExpression(command?.[target.field]));
  const visit = node => {
    if (node.op === 'call') {
      if (['object', 'property'].includes(node.name) && node.args[0]?.op === 'literal'
        && typeof node.args[0].value === 'string' && !node.args[0].value.startsWith('$')) {
        targets.push({ field: 'expression', id: node.args[0].value });
      }
      node.args.forEach(visit);
    } else if (node.op === 'unary') visit(node.value);
    else if (node.op === 'binary') { visit(node.left); visit(node.right); }
    else if (node.op === 'if') { visit(node.condition); visit(node.yes); visit(node.no); }
  };
  for (const value of Object.values(command || {})) if (isExpression(value)) visit(parseExpression(value.expr));
  return targets;
}

function uniqueCopyId(base, used) {
  let id = base;
  while (id.length > ID_LIMIT || used.has(id)) {
    id = `${base.slice(0, ID_LIMIT - 17)}_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
  }
  used.add(id);
  return id;
}

function copySceneEvents(events, mapping, idFor) {
  const used = new Set(mapping.values());
  const eventIds = new Map(events.map(event => [event.id, uniqueCopyId(idFor(event), used)]));
  return events.map(event => {
    const copy = remapReferences(structuredClone(event), mapping);
    copy.id = eventIds.get(event.id);
    if (event.parentId !== undefined) {
      if (!eventIds.has(event.parentId)) throw new Error('Cannot copy a sub-event without its parent rule');
      copy.parentId = eventIds.get(event.parentId);
    }
    return copy;
  });
}

/**
 * Captures the given objects (and the events that own them) into a scene. Object
 * coordinates become relative to the scene origin, so placing the scene anywhere
 * reproduces the layout.
 */
export function captureScene(project, entityIds, { id = newSceneId(), name } = {}) {
  const ids = [...new Set(entityIds)];
  if (!ids.length) throw new Error('Select at least one object to capture a scene');
  if (ids.length > MAX_SCENE_ENTITIES) throw new Error(`A scene holds at most ${MAX_SCENE_ENTITIES} objects`);
  const entities = ids.map(id => project.map.entities.find(entity => entity.id === id));
  if (entities.some(entity => !entity)) throw new Error('The selection references an object that no longer exists');
  if (entities.some(entity => entity.type === 'player')) throw new Error('A scene cannot contain the player object');
  const bounds = {
    minX: Math.min(...entities.map(entity => entity.x)), maxX: Math.max(...entities.map(entity => entity.x)),
    minY: Math.min(...entities.map(entity => entity.y)), maxY: Math.max(...entities.map(entity => entity.y)),
  };
  const origin = { x: round((bounds.minX + bounds.maxX) / 2), y: round((bounds.minY + bounds.maxY) / 2) };
  const owned = new Set(ids);
  const events = sceneEventsForEntities(project.events, owned);
  // A rule that names an object the scene does not carry would dangle the moment that
  // object is deleted, or the scene is dropped into a map that has no such object. The
  // node exporter already leaves those rules out, and a captured scene must be
  // self-contained the same way, so owned rules are kept only when everything they name
  // travels with the scene. Sub-events of a dropped rule go with it.
  const kept = new Set();
  const selfContained = events.filter(event => {
    const outside = [event.condition, ...(event.conditions || []), ...(event.actions || [])]
      .flatMap(sceneEventTargets).some(target => !owned.has(target.id));
    if (outside || event.parentId && !kept.has(event.parentId)) return false;
    kept.add(event.id);
    return true;
  });
  const joints = (project.map.joints || []).filter(joint => jointWithin(joint, owned));
  if (selfContained.length > MAX_SCENE_EVENTS) throw new Error(`A scene holds at most ${MAX_SCENE_EVENTS} events`);
  return {
    id,
    name: (name || `Scene ${project.scenes ? project.scenes.length + 1 : 1}`).slice(0, 100),
    origin,
    entities: entities.map(entity => {
      const copy = structuredClone({ ...entity, x: entity.x - origin.x, y: entity.y - origin.y });
      delete copy.groupId;
      if (copy.parentId && !owned.has(copy.parentId)) delete copy.parentId;
      for (const field of ['targetId', 'cameraFollow']) {
        const value = copy[field];
        if (typeof value !== 'string' || value.startsWith('$')) continue;
        const target = entities.find(item => item.id === value || field === 'cameraFollow' && item.name === value);
        if (!target || !owned.has(target.id)) delete copy[field];
        else copy[field] = target.id;
      }
      bakePathRamp(copy);
      return copy;
    }),
    events: structuredClone(selfContained),
    joints: joints.map(joint => transformJoint(structuredClone(joint), { x: -origin.x, y: -origin.y })),
  };
}

/**
 * Copies a scene into a map at x/y/angle. Every object and event gets a fresh id and
 * event references are rewritten, so instances never share identifiers.
 */
export function instantiateScene(scene, { x = 0, y = 0, angle = 0, prefix = newSceneId().replace('scene_', 'instance_') } = {}) {
  if (!scene || !Array.isArray(scene.entities)) throw new Error('Unknown scene');
  const mapping = new Map();
  const used = new Set();
  for (const entity of scene.entities) {
    mapping.set(entity.id, uniqueCopyId(`${prefix}_${entity.id}`, used));
  }
  const entities = scene.entities.map(entity => {
    const offset = rotate(entity.x, entity.y, angle);
    const copy = remapReferences(structuredClone(entity), mapping);
    copy.id = mapping.get(entity.id);
    if (entity.parentId) copy.parentId = mapping.get(entity.parentId);
    delete copy.groupId;
    copy.x = round(x + offset.x);
    copy.y = round(y + offset.y);
    copy.angle = (Number(entity.angle) || 0) + angle;
    return copy;
  });
  const events = copySceneEvents(scene.events || [], mapping, event => `${prefix}_${event.id}`);
  // A placed copy keeps its joints, re-pointed at the copied objects.
  const joints = (scene.joints || []).map(joint =>
    transformJoint(remapJoint(joint, mapping, { id: newJointId() }), { x, y, angle }));
  return { entities, events, joints, prefix };
}

export function placeSceneInstance(project, scene, options = {}) {
  const placed = instantiateScene(scene, options);
  if (!placed.entities.length) throw new Error(`Scene ${scene.name} has no objects`);
  if ((project.map.joints || []).length + placed.joints.length > MAX_JOINTS) throw new Error(`A map holds at most ${MAX_JOINTS} joints`);
  project.map.entities.push(...placed.entities);
  project.events.push(...placed.events);
  if (placed.joints.length) project.map.joints = [...(project.map.joints || []), ...placed.joints];
  const rootId = placed.entities.find(entity => !entity.parentId)?.id || placed.entities[0].id;
  placed.group = createSceneInstanceGroup(project, placed.entities.map(entity => entity.id), {
    name: scene.name, sceneId: scene.id, rootId, id: placed.prefix,
  });
  return placed;
}

/**
 * Replaces layout objects with a placed instance of a scene that carries them.
 *
 * This is how a bare model becomes a node scene: an object that is only a mesh has nowhere to keep
 * a CollisionShape3D, so the object is captured, the caller adds whatever the scene needs, and the
 * instance takes the captured objects' place. Rules that named them are re-pointed at their copies
 * — a replacement that leaves scripts behind is not a replacement — and the events and joints that
 * travel inside the scene are removed from the layout so nothing is scripted twice.
 */
export function replaceObjectsWithScene(project, entityIds, { name, prepare = null } = {}) {
  const ids = [...new Set(entityIds)];
  const scene = captureScene(project, ids, { name });
  prepare?.(scene);
  project.scenes ||= [];
  project.scenes.push(scene);
  const placed = placeSceneInstance(project, scene, { x: scene.origin.x, y: scene.origin.y });
  const mapping = new Map(scene.entities.map((copy, index) => [copy.id, placed.entities[index].id]));
  const carried = new Set((scene.events || []).map(event => event.id));
  const replaced = new Set(ids);
  project.events = (project.events || []).filter(event => !carried.has(event.id));
  project.map.entities = project.map.entities.filter(entity => !replaced.has(entity.id));
  project.map.joints = (project.map.joints || []).filter(joint => !replaced.has(joint.a) && !replaced.has(joint.b));
  rewriteEntityReferences(project, mapping);
  return { scene, placed, mapping };
}

/** True when the scene has something to draw, so empty scenes can be reported. */
export function sceneIsEmpty(scene) {
  return !scene?.entities?.length;
}

/* ------------------------------------------------------------------------- *
 * Scene object editing
 *
 * A scene's objects are also its node tree: `parentId` groups them the way a Godot
 * scene groups nodes, so an editor can fold a group, move a whole branch and show
 * where each object belongs. Coordinates stay absolute inside the scene (a child is
 * not re-based on its parent), so placing a scene in a map behaves exactly as before
 * and an imported or captured scene is still a flat list.
 * ------------------------------------------------------------------------- */

const MAX_DEPTH = 16;

/** Children of every parent, in stored order, with the roots under `''`. */
export function sceneChildren(scene) {
  const known = new Set((scene?.entities || []).map(entity => entity.id));
  const children = new Map();
  for (const entity of scene?.entities || []) {
    const parent = entity.parentId && known.has(entity.parentId) && entity.parentId !== entity.id ? entity.parentId : '';
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(entity);
  }
  return children;
}

/** Depth of each object (roots are 0), clamped so a malformed chain cannot loop. */
export function sceneDepths(scene) {
  const children = sceneChildren(scene), depths = new Map();
  const walk = (parent, depth) => {
    for (const entity of children.get(parent) || []) {
      depths.set(entity.id, depth);
      if (depth < MAX_DEPTH) walk(entity.id, depth + 1);
    }
  };
  walk('', 0);
  for (const entity of scene?.entities || []) if (!depths.has(entity.id)) depths.set(entity.id, 0);
  return depths;
}

/** An object plus everything grouped under it, parents first. */
export function sceneSubtree(scene, id) {
  const children = sceneChildren(scene), out = [];
  const walk = (entity) => {
    out.push(entity);
    for (const child of children.get(entity.id) || []) walk(child);
  };
  const root = (scene?.entities || []).find(entity => entity.id === id);
  if (root) walk(root);
  return out;
}

/** Every object that would be shown folded with `id` collapsed. */
export function sceneDescendants(scene, id) {
  return sceneSubtree(scene, id).slice(1).map(entity => entity.id);
}

/** A free id for a scene object, derived from the base it was copied from. */
export function sceneEntityId(scene, base, reserved = new Set()) {
  const used = new Set((scene.entities || []).map(entity => entity.id));
  for (const id of reserved) used.add(id);
  const id = uniqueCopyId(base, used);
  reserved.add(id);
  return id;
}

/** A new, empty scene with the name the caller asked for. */
export function newScene(name = 'Scene') {
  return { id: newSceneId(), name: String(name).slice(0, 100), origin: { x: 0, y: 0 }, entities: [], events: [], joints: [] };
}

/** Adds an object under `parentId` (or at the root) and returns it. */
export function addSceneObject(scene, { type = 'decoration', name, x = 0, y = 0, parentId = null, ...rest } = {}) {
  if (!Array.isArray(scene.entities)) throw new Error('Scene has no object list');
  if (scene.entities.length >= MAX_SCENE_ENTITIES) throw new Error(`A scene holds at most ${MAX_SCENE_ENTITIES} objects`);
  if (parentId && !scene.entities.some(entity => entity.id === parentId)) throw new Error('Unknown parent object');
  const label = name || `New ${type}`;
  const entity = {
    id: sceneEntityId(scene, `node_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'object'}`),
    type, name: String(label).slice(0, 100), x: round(x), y: round(y), angle: 0, elevation: 0,
    ...(parentId ? { parentId } : {}),
    ...(type === 'light' ? { light: { color: '#ffbd72', intensity: 1, radius: 192 } } : {}),
    ...rest,
  };
  scene.entities.push(entity);
  return entity;
}

/** Removes objects, everything grouped under them, and the events that scripted them. */
export function removeSceneObjects(scene, ids) {
  const removing = new Set();
  for (const id of [].concat(ids)) for (const entity of sceneSubtree(scene, id)) removing.add(entity.id);
  if (!removing.size) return { removed: 0, events: 0 };
  // A node another node's rule still names has to lose those names in the same pass: a scene is
  // not validated against its own event targets, so a leftover reference would sit there silently
  // and the rule would do nothing at play time.
  const stripped = stripEntityReferences({ events: [] }, removing, { scene });
  scene.entities = scene.entities.filter(entity => !removing.has(entity.id));
  const joints = (scene.joints || []).length;
  scene.joints = pruneJoints(scene.joints, scene.entities.map(entity => entity.id));
  return { removed: removing.size, events: stripped.events, joints: joints - scene.joints.length };
}

/** Copies an object (and its group) with fresh ids, nudged so the copy is visible. */
export function duplicateSceneObject(scene, id, { offset = 32 } = {}) {
  const subtree = sceneSubtree(scene, id);
  if (!subtree.length) throw new Error('That object no longer exists');
  const added = subtree.length;
  if (scene.entities.length + added > MAX_SCENE_ENTITIES) throw new Error(`A scene holds at most ${MAX_SCENE_ENTITIES} objects`);
  const owned = new Set(subtree.map(entity => entity.id));
  const sourceEvents = sceneEventsForEntities(scene.events || [], owned);
  if ((scene.events || []).length + sourceEvents.length > MAX_SCENE_EVENTS) throw new Error(`A scene holds at most ${MAX_SCENE_EVENTS} events`);
  const sourceJoints = (scene.joints || []).filter(joint => jointWithin(joint, owned));
  if ((scene.joints || []).length + sourceJoints.length > MAX_JOINTS) throw new Error(`A scene holds at most ${MAX_JOINTS} joints`);
  const mapping = new Map();
  const reserved = new Set();
  for (const entity of subtree) mapping.set(entity.id, sceneEntityId(scene, `${entity.id}_copy`, reserved));
  // Copies must read differently in the scene tree the way every other copy path does, so a
  // second duplicate lands on "Lamp copy 2" instead of a second node that is also called
  // "Lamp copy". Names are de-duplicated across the batch and against the scene.
  const usedNames = new Set((scene.entities || []).map(item => item.name));
  const freshName = base => {
    const trimmed = String(base).slice(0, 100);
    if (!usedNames.has(trimmed)) { usedNames.add(trimmed); return trimmed; }
    for (let index = 2; ; index++) {
      const suffix = ` ${index}`;
      const candidate = `${trimmed.slice(0, 100 - suffix.length)}${suffix}`;
      if (!usedNames.has(candidate)) { usedNames.add(candidate); return candidate; }
    }
  };
  const copies = subtree.map(entity => {
    const copy = remapReferences(structuredClone(entity), mapping);
    copy.id = mapping.get(entity.id);
    if (entity.parentId && mapping.has(entity.parentId)) copy.parentId = mapping.get(entity.parentId);
    copy.x = round(entity.x + offset);
    copy.y = round(entity.y + offset);
    copy.name = freshName(`${entity.name} copy`);
    return copy;
  });
  const idMap = mapping;
  const events = copySceneEvents(sourceEvents, idMap,
    event => `${event.id}_copy_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`);
  const joints = sourceJoints.map(joint =>
    transformJoint(remapJoint(joint, idMap, { id: newJointId() }), { x: offset, y: offset }));
  scene.entities.push(...copies);
  scene.events = [...(scene.events || []), ...events];
  scene.joints = [...(scene.joints || []), ...joints];
  return { ids: copies.map(copy => copy.id), root: mapping.get(id), joints: joints.map(joint => joint.id) };
}

/** Moves an object (with its group) under another object, or back to the scene root. */
export function reparentSceneObject(scene, id, parentId) {
  const entity = (scene.entities || []).find(item => item.id === id);
  if (!entity) throw new Error('That object no longer exists');
  if (parentId) {
    if (parentId === id) throw new Error('An object cannot be grouped under itself');
    if (!scene.entities.some(item => item.id === parentId)) throw new Error('Unknown parent object');
    if (sceneDescendants(scene, id).includes(parentId)) throw new Error('An object cannot be grouped under its own child');
  }
  if (parentId) entity.parentId = parentId;
  else delete entity.parentId;
  return entity;
}

/**
 * Drops an object where the pointer let go: under a parent, and among that parent's children
 * immediately before or after one of its siblings.
 *
 * Godot's scene tree drops into the middle of a row to reparent and onto the top or bottom edge to
 * reorder, and both are the same operation from the data's side — a parent plus a place in the
 * order. Stored order *is* display order (`sceneChildren` keeps it), so giving the node a new place
 * means moving its record to sit beside the reference's.
 */
export function placeSceneObject(scene, id, parentId, { before = null, after = null } = {}) {
  const reference = before || after;
  if (reference && reference !== id) {
    const target = scene.entities.find(item => item.id === reference);
    if (!target) throw new Error('That reference node no longer exists');
    if ((target.parentId || null) !== (parentId || null)) {
      throw new Error('A node can only be placed beside one of its new siblings');
    }
  }
  const entity = reparentSceneObject(scene, id, parentId);
  if (!reference || reference === id) return entity;
  scene.entities = scene.entities.filter(item => item.id !== id);
  const index = scene.entities.findIndex(item => item.id === reference);
  if (index < 0) { scene.entities.push(entity); return entity; }
  scene.entities.splice(!before && after ? index + 1 : index, 0, entity);
  return entity;
}

/** Reorders an object among its siblings; `direction` is -1 (up) or 1 (down). */
export function moveSceneObject(scene, id, direction) {
  const entity = (scene?.entities || []).find(item => item.id === id);
  if (!entity) throw new Error('That object no longer exists');
  const siblings = (sceneChildren(scene).get(entity.parentId || '') || []).map(sibling => sibling.id);
  const index = siblings.indexOf(id), target = index + Math.sign(direction);
  if (index < 0 || target < 0 || target >= siblings.length) return false;
  // Stored order is the display order, so swap the two records in the array.
  const order = new Map(scene.entities.map((item, position) => [item.id, position]));
  const swap = siblings[target];
  const first = order.get(id), second = order.get(swap);
  const temporary = scene.entities[first];
  scene.entities[first] = scene.entities[second];
  scene.entities[second] = temporary;
  return true;
}

/** Renames one object, rejecting empty names. */
export function renameSceneObject(scene, id, name) {
  const entity = (scene?.entities || []).find(item => item.id === id);
  if (!entity) throw new Error('That object no longer exists');
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('An object name cannot be empty');
  if (clean.length > 100) throw new Error('Object names are limited to 100 characters');
  entity.name = clean;
  return entity;
}

/* ------------------------------------------------------------------------- *
 * Assets on scene objects
 *
 * Dropping an asset on a scene is the same gesture as dropping it on the layout: a
 * picture becomes the object's sprite, a 3D model becomes its mesh, and dropping it on
 * empty space places a new decoration that already carries it.
 * ------------------------------------------------------------------------- */

const SPRITE_ASSET_KINDS = ['sprite', 'weapon', 'flat', 'texture', 'sky', 'image', 'hud'];

/** The component that consumes an embedded scene resource. */
export function sceneAssetUse(asset) {
  if (!asset || typeof asset !== 'object') return null;
  if (asset.kind === 'model') return 'model';
  if (asset.kind === 'sound') return 'sound';
  if (asset.kind === 'video') return 'projector';
  return SPRITE_ASSET_KINDS.includes(asset.kind) ? 'sprite' : null;
}

export function uniqueSceneName(scene, base) {
  const names = new Set((scene.entities || []).map(entity => entity.name));
  if (!names.has(base)) return base;
  for (let index = 2; ; index++) if (!names.has(`${base} ${index}`)) return `${base} ${index}`;
}

/** The name a newly placed object takes from an asset: the file name without its extension. */
export function sceneAssetName(asset) {
  const base = String(asset?.name || 'Object').replace(/\.[^.]+$/, '').trim();
  return (base || 'Object').slice(0, 100);
}

/** Points an existing scene object at an asset, dropping the other kind of artwork. */
export function setSceneObjectAsset(scene, id, asset) {
  const entity = (scene?.entities || []).find(item => item.id === id);
  if (!entity) throw new Error('That object no longer exists');
  const use = sceneAssetUse(asset);
  if (!use) throw new Error(`${asset?.name || 'That asset'} is not a picture, model, sound or video`);
  if (use === 'sound') {
    entity.sound = { autoplay: true, loop: true, volume: 1, radius: 1024, ...entity.sound, assetId: asset.id };
    return `Sound ${asset.name} set on ${entity.name}`;
  }
  if (use === 'projector' || use === 'sprite' && entity.projector) {
    entity.projector = { width: 128, height: 72, opacity: 1, autoplay: true, loop: true, muted: true,
      ...entity.projector, assetId: asset.id };
    delete entity.modelAsset;
    delete entity.animation;
    return `Projection ${asset.name} set on ${entity.name}`;
  }
  if (use === 'model') {
    // The other kinds are dropped, the way the sprite branch below drops a model: a node keeps one
    // picture at a time. `entityRepresentation` tests `projector` before `modelAsset`, so a screen
    // that kept its projector went on drawing the video plane and the model never appeared — while
    // the scene canvas (which tests `modelAsset` first) showed the model.
    entity.modelAsset = asset.id;
    delete entity.animation;
    delete entity.projector;
    delete entity.media;
    return `Model ${asset.name} set on ${entity.name}`;
  }
  const hadModel = Boolean(entity.modelAsset);
  entity.spriteAsset = asset.id;
  if (hadModel) { delete entity.modelAsset; delete entity.animation; }
  return `Sprite ${asset.name} set on ${entity.name}${hadModel ? ' (3D model removed)' : ''}`;
}

/** Places a new object that already carries `asset`, at x/y, optionally under a parent. */
export function addSceneObjectFromAsset(scene, asset, { x = 0, y = 0, parentId = null, type = 'decoration' } = {}) {
  const use = sceneAssetUse(asset);
  if (!use) throw new Error(`${asset?.name || 'That asset'} is not a picture, model, sound or video`);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Drop the asset inside the scene view to place it');
  const entity = addSceneObject(scene, { type, name: uniqueSceneName(scene, sceneAssetName(asset)), x, y, parentId });
  setSceneObjectAsset(scene, entity.id, asset);
  if (use === 'model') entity.modelScale = 32;
  return entity;
}

/** Copies a layout object into a scene, so dragging an object tile into a scene works. */
export function addSceneObjectFromEntity(scene, entity, { x = 0, y = 0, parentId = null } = {}) {
  if (!entity) throw new Error('That object no longer exists');
  if (entity.type === 'player') throw new Error('A scene cannot contain the player object');
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Drop the object inside the scene view');
  const copy = structuredClone(entity);
  copy.id = sceneEntityId(scene, `${entity.id}_in_scene`);
  copy.x = round(x);
  copy.y = round(y);
  copy.name = uniqueSceneName(scene, entity.name).slice(0, 100);
  delete copy.parentId;
  // A layout group is a label the project owns, not a property of the object: dropping a
  // grouped tile into a scene must not carry its group id, or the node would later be
  // reported as "its layout group was not included" and keep a reference to nothing.
  delete copy.groupId;
  // A follow or attack target is an id of an object the scene does not hold, exactly as when a
  // scene is captured; keeping it would point at the layout original (or nothing) once the scene
  // is placed. Special targets stay, and a target that is this object follows the copy.
  for (const field of ['targetId', 'cameraFollow']) {
    const value = copy[field];
    if (typeof value !== 'string' || value.startsWith('$')) continue;
    const self = value === entity.id || field === 'cameraFollow' && value === entity.name;
    if (self) copy[field] = copy.id; else delete copy[field];
  }
  if (parentId) copy.parentId = parentId;
  if ((scene.entities || []).length >= MAX_SCENE_ENTITIES) throw new Error(`A scene holds at most ${MAX_SCENE_ENTITIES} objects`);
  scene.entities.push(copy);
  return copy;
}

/**
 * Nesting a scene inside another scene, which is how a Godot scene instance behaves:
 * the copied nodes become children of one group node named after the source.
 */
export function nestScene(scene, source, { x = 0, y = 0, parentId = null } = {}) {
  if (!source || !Array.isArray(source.entities)) throw new Error('That scene object no longer exists');
  if (source.id === scene.id) throw new Error('A scene cannot be placed inside itself');
  if (!source.entities.length) throw new Error(`${source.name} has no objects to place`);
  if ((scene.entities || []).length + source.entities.length + 1 > MAX_SCENE_ENTITIES) {
    throw new Error(`A scene holds at most ${MAX_SCENE_ENTITIES} objects`);
  }
  const owned = new Set(source.entities.map(entity => entity.id));
  const events = source.events || [];
  if ((scene.events || []).length + events.length > MAX_SCENE_EVENTS) throw new Error(`A scene holds at most ${MAX_SCENE_EVENTS} events`);
  const sourceJoints = (source.joints || []).filter(joint => jointWithin(joint, owned));
  if ((scene.joints || []).length + sourceJoints.length > MAX_JOINTS) throw new Error(`A scene holds at most ${MAX_JOINTS} joints`);
  const nested = { ...scene, entities: [...scene.entities] };
  const group = addSceneObject(nested, {
    type: 'decoration', name: uniqueSceneName(scene, source.name).slice(0, 100), x, y, parentId,
  });
  const reserved = new Set();
  const mapping = new Map(source.entities.map(entity => [entity.id, sceneEntityId(nested, `${group.id}_${entity.id}`, reserved)]));
  const copies = source.entities.map(entity => {
    const copy = remapReferences(structuredClone(entity), mapping);
    copy.id = mapping.get(entity.id);
    copy.parentId = entity.parentId && mapping.has(entity.parentId) ? mapping.get(entity.parentId) : group.id;
    copy.x = round(entity.x + group.x);
    copy.y = round(entity.y + group.y);
    return copy;
  });
  const eventCopies = copySceneEvents(events, mapping,
    event => `${event.id}_nest_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`);
  const jointCopies = sourceJoints.map(joint =>
    transformJoint(remapJoint(joint, mapping, { id: newJointId() }), { x: group.x, y: group.y }));
  scene.entities.push(group, ...copies);
  scene.events = [...(scene.events || []), ...eventCopies];
  scene.joints = [...(scene.joints || []), ...jointCopies];
  return { group, ids: copies.map(copy => copy.id), joints: jointCopies.map(joint => joint.id) };
}

/**
 * The artwork a scene object draws: the sprite image and its world size, or the model's
 * preview picture. The scene view uses this so assigning an asset visibly changes
 * something instead of leaving a plain box.
 */
export function sceneArtwork(entity, assets) {
  if (!entity) return null;
  const find = id => (assets || []).find(asset => asset && asset.id === id) || null;
  if (entity.modelAsset) {
    const asset = find(entity.modelAsset);
    const size = Math.max(1, Number(entity.modelScale) || 32);
    return { kind: 'model', asset, src: asset?.preview || null, width: size, height: size,
      label: asset?.name || entity.modelAsset };
  }
  if (entity.spriteAsset) {
    const asset = find(entity.spriteAsset);
    if (!asset) return null;
    const scale = Number(entity.spriteScale) || 1;
    return { kind: 'sprite', asset, src: asset.src || null,
      width: Math.max(1, (asset.width || 32) * scale), height: Math.max(1, (asset.height || 32) * scale),
      label: asset.name };
  }
  return null;
}
