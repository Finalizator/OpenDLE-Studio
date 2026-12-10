import { addSceneObject, sceneSubtree, uniqueSceneName } from './scenes.js';
import { formDrag } from './gizmo-math.js';
import { modelOrientation, modelPoseFromOrientation, rotateQuaternion, multiplyQuaternion, axisRotation } from './entity-visuals.js';
import { MEDIA_NODE_DEFAULTS } from './media-nodes.js';
import { jointWithin } from './joints.js';
import { COLLISION_BODIES, collisionSize, effectiveCollisionMode } from './model-collision.js';

const mesh = shape => ({ type: 'decoration', nodeKind: 'mesh',
  mesh: { ...MEDIA_NODE_DEFAULTS.mesh, shape } });
export const SCENE_NODE_TYPES = [
  { id: 'node3d', name: 'Node3D', category: 'Spatial', description: 'Transform and organize a branch of child nodes.', defaults: { type: 'decoration', nodeKind: 'node3d' } },
  { id: 'marker', name: 'Marker3D', category: 'Spatial', description: 'A visible editor reference point; no artwork in play.', defaults: { type: 'decoration', nodeKind: 'marker' } },
  { id: 'sprite', name: 'Sprite3D', category: 'Visual', description: 'An oriented sprite plane with editable dimensions and texture.', defaults: { type: 'decoration', nodeKind: 'sprite', spritePlane: MEDIA_NODE_DEFAULTS.spritePlane } },
  { id: 'billboard', name: 'Billboard sprite', category: 'Visual', description: 'A Doom-style sprite that turns to face the camera.', defaults: { type: 'decoration' } },
  ...['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane'].map(shape => ({
    id: shape, name: `${shape[0].toUpperCase()}${shape.slice(1)} mesh`, category: 'Geometry',
    description: `Editable ${shape} geometry with color, texture and optional physics.`, defaults: mesh(shape),
  })),
  { id: 'sound', name: 'AudioStreamPlayer3D', category: 'Media', description: 'An embedded positional sound with range, looping and volume.', defaults: { type: 'decoration', nodeKind: 'sound', sound: MEDIA_NODE_DEFAULTS.sound } },
  { id: 'projector', name: 'VideoProjector3D', category: 'Media', description: 'An image or video displayed on a projection plane.', defaults: { type: 'decoration', nodeKind: 'projector', projector: MEDIA_NODE_DEFAULTS.projector } },
  { id: 'terminal', name: 'InteractiveScreen3D', category: 'Interface', description: 'A surface-operated screen with local digits and a submitted signal.', defaults: { type: 'decoration', nodeKind: 'terminal', variables: { digits: '' }, signals: ['submitted'], terminal: { ...MEDIA_NODE_DEFAULTS.terminal, variable: null, inputVariable: 'digits', submitSignal: 'submitted', mode: 'terminal', title: 'Terminal', buttons: [{ label: 'Enable', value: 1 }, { label: 'Disable', value: 0 }] } } },
  { id: 'keypad', name: 'Code lock', category: 'Interface', description: 'A surface keypad that stores local digits and emits submitted for visual-script conditions.', defaults: { type: 'decoration', nodeKind: 'terminal', variables: { digits: '' }, signals: ['submitted'], terminal: { ...MEDIA_NODE_DEFAULTS.terminal, variable: null, inputVariable: 'digits', submitSignal: 'submitted', width: 48, height: 64, resolutionWidth: 384, resolutionHeight: 512, title: 'Access control' } } },
  { id: 'light', name: 'PointLight3D', category: 'Lighting', description: 'A point light with color, intensity and radius.', defaults: { type: 'light', nodeKind: 'light' } },
  { id: 'area', name: 'Area3D', category: 'Physics', description: 'A scriptable interaction volume, invisible in play.', defaults: { type: 'zone', nodeKind: 'zone', area: { shape: 'box', width: 128, height: 128, depth: 128, radius: 64 } } },
  { id: 'body', name: 'RigidBody3D', category: 'Physics', description: 'A dynamic box mesh and matching rigid body.', defaults: { ...mesh('box'), physics: { body: 'dynamic', shape: 'box', width: 64, height: 64, depth: 64, radius: 32, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: false } } },
  { id: 'static', name: 'StaticBody3D', category: 'Physics', description: 'A fixed box mesh with solid collision.', defaults: { ...mesh('box'), physics: { body: 'fixed', shape: 'box', width: 64, height: 64, depth: 64, radius: 32, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true } } },
  { id: 'enemy', name: 'Enemy', category: 'Gameplay', description: 'An enemy with sprite/model artwork, health and object events.', defaults: { type: 'enemy', nodeKind: 'enemy', health: 20 } },
  { id: 'pickup', name: 'Pickup', category: 'Gameplay', description: 'A pickup with sprite/model artwork and object events.', defaults: { type: 'pickup', nodeKind: 'pickup' } },
  { id: 'ramp', name: 'Ramp', category: 'Geometry', description: 'A procedural ramp; geometry is generated from slope, length and width.', defaults: { type: 'ramp', nodeKind: 'ramp', ramp: { slope: 30, length: 192, width: 96, facing: 'left' } } },
  { id: 'panel', name: 'Panel', category: 'Visual', description: 'A translucent physical panel or glass surface.', defaults: { type: 'decoration', nodeKind: 'panel', panel: { width: 128, height: 128, thickness: 2, opacity: .35, roughness: .12, metalness: 0, color: '#d7e8f2' } } },
  // A point of view rather than a thing: placed where a cutscene should look from, then
  // selected by the Camera: switch actions. No artwork in play.
  { id: 'camera', name: 'Camera3D', category: 'Gameplay',
    description: 'A point of view a script can switch to, with its own field of view, pitch and eye height.',
    defaults: { type: 'camera', nodeKind: 'camera', cameraFov: 90, cameraPitch: 0, cameraHeight: 48 } },
];

/**
 * A generated shape, not a catalog preset.
 *
 * A CollisionShape3D only means something underneath the node whose geometry it copies, so it is
 * left out of the catalog a user browses and created by "Generate collision mesh" instead —
 * the same way Godot's mesh menu builds the child rather than asking for it to be dragged in.
 */
export const COLLISION_NODE_TYPE = {
  id: 'collision', name: 'CollisionShape3D', category: 'Physics',
  description: 'A collision shape generated from its parent node; solid in play, invisible until shown.',
};
export function sceneNodeType(entity) {
  if (entity.collision) return 'collision';
  if (entity.terminal) return entity.terminal.mode === 'keypad' ? 'keypad' : 'terminal';
  if (entity.mesh) return entity.mesh.shape;
  if (entity.spritePlane) return 'sprite';
  if (entity.projector) return 'projector';
  if (entity.sound) return 'sound';
  if (entity.panel) return 'panel';
  if (entity.nodeKind) return entity.nodeKind === 'zone' ? 'area' : entity.nodeKind;
  return entity.type === 'decoration' ? 'billboard' : entity.type === 'zone' ? 'area' : entity.type;
}

export function sceneNodeLabel(entity) {
  if (entity.collision) return COLLISION_NODE_TYPE.name;
  return SCENE_NODE_TYPES.find(type => type.id === sceneNodeType(entity))?.name || entity.type;
}

export function sceneNodeSupportsTilt(entity) {
  return Boolean(entity.modelAsset || entity.mesh || entity.spritePlane && !entity.spritePlane.billboard
    || entity.projector || entity.terminal || ['node3d', 'marker', 'sound', 'light', 'camera'].includes(entity.nodeKind));
}

/** The node a generated collision shape belongs to, or null when its parent is gone. */
export function collisionParent(entities, entity) {
  if (!entity?.parentId) return null;
  return (entities || []).find(item => item.id === entity.parentId) || null;
}

/**
 * The body a generated collision shape gives its parent.
 *
 * The parent's own `physics` is not consulted: a node with a CollisionShape3D child is collided by
 * that child, exactly as a StaticBody3D is by the shapes under it. A triangle mesh can only be a
 * static shape, so a moving body is given the hull of the same faces rather than silently becoming
 * a box the user never asked for.
 */
export function collisionPhysics(entities, entity) {
  const collision = entity?.collision;
  const parent = collisionParent(entities, entity);
  if (!collision || !parent) return null;
  const body = COLLISION_BODIES.includes(collision.body) ? collision.body : 'fixed';
  // A primitive mesh node has no model triangles to read, so its shape is the box it is drawn as.
  const mode = parent.modelAsset ? effectiveCollisionMode(collision.mode, body) : 'box';
  const width = Math.max(.1, Number(collision.width) || 32);
  const height = Math.max(.1, Number(collision.height) || 32);
  const depth = Math.max(.1, Number(collision.depth) || 32);
  return {
    body, shape: mode === 'box' ? 'box' : 'model', ...(mode === 'box' ? {} : { modelCollision: mode }),
    // A simplified collider is its own mesh asset; the object still draws the model it always did.
    ...(mode !== 'box' && collision.asset ? { collisionAsset: collision.asset } : {}),
    width, height, depth, radius: Math.max(width, depth) / 2,
    mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: body !== 'dynamic',
  };
}

/**
 * The entities a level is actually played with: generated shapes are not things of their own.
 *
 * A collision shape has no artwork and no behaviour — it is the body its parent gets — so it never
 * reaches the runtime as an object. Its parent takes the collider instead, in place of whatever
 * `physics` an older copy of the node carried.
 */
export function applyCollisionNodes(entities) {
  const configs = new Map();
  for (const entity of entities || []) {
    if (!entity.collision || !entity.parentId) continue;
    const config = collisionPhysics(entities, entity);
    if (config) configs.set(entity.parentId, config);
  }
  const out = [];
  for (const entity of entities || []) {
    if (entity.collision) continue;
    const config = configs.get(entity.id);
    // "No body" is a decision, not an absence: a node whose physics was switched off stays off,
    // and the shape that is still attached to it is only editor data from then on.
    out.push(config && entity.physics?.body !== 'none' ? { ...entity, physics: config } : entity);
  }
  return out;
}

/**
 * Generates a collision shape for a node, the way Godot's "Create Collision Shape" menu does.
 *
 * The size is measured once and kept on the node, so the runtime needs no model parsing to build
 * the box a primitive or a bounding-box shape uses, and the node stays readable in the project.
 */
export function addCollisionNode(scene, parentId, { asset = null, mode = 'trimesh', body = null, cache = null, mesh = null } = {}) {
  const parent = (scene.entities || []).find(entity => entity.id === parentId);
  if (!parent) throw new Error('Select the node that should become solid');
  if (parent.collision) throw new Error('A collision shape cannot have a collision shape of its own');
  if ((scene.entities || []).some(entity => entity.collision && entity.parentId === parentId))
    throw new Error(`${parent.name} already has a collision shape`);
  if (!parent.modelAsset && !parent.mesh) throw new Error(`Generate collision from a model or mesh node; ${parent.name} has no geometry of its own`);
  const scale = parent.modelAsset ? Math.max(.001, Number(parent.modelScale) || 32) : 1;
  const measured = parent.modelAsset ? collisionSize(asset, cache) : null;
  const volume = measured || sceneNodeDimensions(parent) || { width: 32, height: 32, depth: 32 };
  // A dynamic or kinematic object keeps its body: generating a shape must not turn a crate that
  // falls into a wall that does not.
  const chosenBody = COLLISION_BODIES.includes(body) ? body
    : COLLISION_BODIES.includes(parent.physics?.body) ? parent.physics.body : 'fixed';
  const chosen = parent.modelAsset ? effectiveCollisionMode(mode, chosenBody) : 'box';
  const node = addSceneObject(scene, {
    type: 'decoration', nodeKind: 'collision', name: uniqueSceneName(scene, COLLISION_NODE_TYPE.name),
    x: parent.x, y: parent.y, ...(parent.z !== undefined ? { z: parent.z } : { elevation: parent.elevation || 0 }),
    angle: parent.angle || 0, parentId,
    collision: { mode: chosen, body: chosenBody, show: false,
      // `mesh` is a simplified collider: an asset holding the faces the physics world reads, and
      // the counts it was made from, so the node says how coarse it is.
      ...(mesh && chosen !== 'box' ? { asset: mesh.id, faces: mesh.faces } : {}),
      width: Math.max(.1, volume.width * scale), height: Math.max(.1, volume.height * scale),
      depth: Math.max(.1, volume.depth * scale) },
  });
  // The collider now lives in the child, so a hand-made one on the parent would be a second,
  // contradicting shape. Generation replaces it rather than leaving both to fight.
  delete parent.physics;
  return node;
}

/** Re-measures a generated shape after the parent's model or scale changed. */
export function resizeCollisionNode(scene, id, { asset = null, cache = null } = {}) {
  const node = (scene.entities || []).find(entity => entity.id === id);
  if (!node?.collision) throw new Error('That node is not a collision shape');
  const parent = collisionParent(scene.entities, node);
  if (!parent) throw new Error('A collision shape needs its parent node');
  const scale = parent.modelAsset ? Math.max(.001, Number(parent.modelScale) || 32) : 1;
  const volume = (parent.modelAsset ? collisionSize(asset, cache) : null) || sceneNodeDimensions(parent)
    || { width: node.collision.width, height: node.collision.height, depth: node.collision.depth };
  node.collision.width = Math.max(.1, volume.width * scale);
  node.collision.height = Math.max(.1, volume.height * scale);
  node.collision.depth = Math.max(.1, volume.depth * scale);
  return node;
}

export function createSceneNode(scene, kind, options = {}) {
  const definition = SCENE_NODE_TYPES.find(type => type.id === kind);
  if (!definition) throw new Error(`Unknown scene node type: ${kind}`);
  return addSceneObject(scene, { ...structuredClone(definition.defaults),
    name: uniqueSceneName(scene, definition.name), ...options });
}

export function sceneNodeDimensions(entity) {
  const volume = entity.mesh || entity.spritePlane || entity.projector || entity.terminal || entity.panel || entity.area
    || (entity.physics?.body !== 'none' ? entity.physics : null);
  if (!volume) return null;
  if (!entity.mesh && ['sphere', 'ball', 'capsule', 'cylinder', 'cone'].includes(volume.shape)) {
    const radius = volume.radius || 16;
    // A capsule is at least as tall as its own diameter, the way `areaVolume` and Rapier build it;
    // reporting the raw height said 400 wide and 96 tall at once, and put the pivot inside the base
    // so a wide capsule turned about a point that is not its middle.
    const height = ['sphere', 'ball'].includes(volume.shape) ? radius * 2
      : volume.shape === 'capsule' ? Math.max(radius * 2, volume.height || 32) : volume.height || 32;
    return { width: radius * 2, depth: radius * 2, height };
  }
  return { width: volume.width || (volume.radius || 16) * 2, height: volume.height || 32,
    depth: volume.depth ?? volume.thickness ?? 2 };
}

export function sceneNodePivot(entity) {
  const centred = entity.mesh || entity.spritePlane || entity.projector || entity.terminal || entity.panel || entity.area;
  return { x: entity.x, y: entity.y,
    z: (entity.z ?? entity.elevation ?? 0) + (centred ? sceneNodeDimensions(entity).height / 2 : 0) };
}

function resizeNode(entity, origin, factors) {
  const component = ['mesh', 'spritePlane', 'projector', 'terminal', 'panel', 'area']
    .find(key => origin[key]);
  const keys = component ? [component, ...(origin.physics && origin.physics.body !== 'none' ? ['physics'] : [])]
    : origin.physics && origin.physics.body !== 'none' ? ['physics'] : [];
  for (const key of keys) {
    const volume = structuredClone(origin[key]);
    for (const [field, axis] of [['width', 'x'], ['height', 'z'], ['depth', 'y'], ['thickness', 'y']]) {
      if (volume[field] !== undefined) volume[field] = Math.max(.1, Math.min(4096, origin[key][field] * factors[axis]));
    }
    if (volume.radius !== undefined) {
      const round = ['sphere', 'ball', 'capsule', 'cylinder', 'cone'].includes(volume.shape);
      const factor = round ? factors.x !== 1 ? factors.x : factors.y !== 1 ? factors.y
        : ['sphere', 'ball'].includes(volume.shape) ? factors.z : 1 : Math.min(factors.x, factors.y);
      volume.radius = Math.max(.1, Math.min(2048, origin[key].radius * factor));
      if (['sphere', 'ball'].includes(volume.shape)) volume.height = volume.radius * 2;
      if (volume.shape === 'capsule') volume.height = Math.max(volume.height, volume.radius * 2);
    }
    entity[key] = volume;
  }
  if (origin.modelAsset) entity.modelScale = Math.min(4096, Math.max(.001, (origin.modelScale ?? 32) * factors.x));
  for (const key of ['sound', 'light']) if (origin[key]?.radius !== undefined) {
    entity[key] = { ...origin[key], radius: Math.min(8192, Math.max(1, origin[key].radius * factors.x)) };
  }
  // A ramp is geometry built from its run and its width, so scaling has to change those numbers
  // rather than an unused sprite scale: length runs along its facing (x), width across it (y), and
  // a height drag keeps the slope by scaling the run. Uniform scale changes both.
  if (origin.ramp) {
    const ramp = { ...origin.ramp };
    const uniform = factors.x === factors.y && factors.y === factors.z;
    const along = uniform ? factors.x : factors.z !== 1 ? factors.z : factors.y !== 1 ? 1 : factors.x;
    const across = uniform ? factors.x : factors.x !== 1 ? 1 : factors.y;
    if (along !== 1) {
      ramp.length = Math.min(65536, Math.max(8, Math.round((Number(origin.ramp.length) || 256) * along * 100) / 100));
      if (Number.isFinite(origin.ramp.height)) ramp.height = Math.round(origin.ramp.height * along * 100) / 100;
    }
    if (across !== 1) ramp.width = Math.min(65536, Math.max(8, Math.round((Number(origin.ramp.width) || 256) * across * 100) / 100));
    entity.ramp = ramp;
    return;
  }
  if (!component && !origin.modelAsset && !origin.sound && !origin.light
    && origin.type !== 'camera' && !['node3d', 'marker', 'camera'].includes(origin.nodeKind)) {
    entity.spriteScale = Math.min(16, Math.max(.05, (origin.spriteScale ?? 1) * factors.x));
  }
}

/** Absolute baseline transforms: a branch moves as one and a repeated frame never compounds. */
export function transformSceneNodes(scene, baseline, id, mode, delta, grid = 0, selection = [id]) {
  const root = baseline.entities.find(node => node.id === id);
  if (!root) throw new Error('Selected scene node no longer exists');
  // A generated shape is a component of the node above it: its position is the parent's, and the
  // collider is measured from the parent's geometry, so moving the shape on its own would look
  // like nothing happened. Saying so beats a drag that does nothing.
  if (root.collision) throw new Error(`${root.name} is a collision shape; move the node it belongs to`);
  if (!['move', 'rotate', 'scale', 'form'].includes(mode)) throw new Error('Unknown node transform');
  const snap = value => grid > 0 ? Math.round(value / grid) * grid : value;
  const ids = new Set();
  for (const selectedId of new Set([id, ...selection])) {
    if (!baseline.entities.some(node => node.id === selectedId)) throw new Error('Selected scene node no longer exists');
    for (const node of sceneSubtree(baseline, selectedId)) ids.add(node.id);
  }
  const before = baseline.entities.filter(node => ids.has(node.id));
  if (mode === 'form' && new Set(selection).size > 1) throw new Error('Form works on one node at a time');
  const rootZ = root.z ?? root.elevation ?? 0;
  if (mode === 'rotate' && delta.axis && delta.axis !== 'z' && !sceneNodeSupportsTilt(root)) {
    throw new Error('This node supports yaw rotation only');
  }
  const pivot = sceneNodePivot(root);
  const shift = { x: delta.x ? snap(root.x + delta.x) - root.x : 0,
    y: delta.y ? snap(root.y + delta.y) - root.y : 0,
    z: delta.z ? snap(rootZ + delta.z) - rootZ : 0 };
  const degrees = delta.angle || 0;
  const rotationAxis = delta.axis === 'x' ? [1, 0, 0] : delta.axis === 'y' ? [0, 0, 1] : [0, 1, 0];
  let turn = axisRotation(rotationAxis, delta.axis === 'x' || delta.axis === 'y' ? degrees : -degrees);
  if (mode === 'rotate' && delta.local && (delta.axis === 'x' || delta.axis === 'y')) {
    const key = delta.axis === 'x' ? 'pitch' : 'roll', pose = structuredClone(root);
    pose.modelTilt = { ...root.modelTilt, [key]: (root.modelTilt?.[key] || 0) + degrees };
    delete pose.rotation;
    const q = modelOrientation(root);
    turn = multiplyQuaternion(modelOrientation(pose), [-q[0], -q[1], -q[2], q[3]]);
  }
  let factors = { x: delta.scale ?? 1, y: delta.scale ?? 1, z: delta.scale ?? 1 };
  if (mode === 'scale' && delta.axis && (root.ramp || sceneNodeDimensions(root))) factors = { x: 1, y: 1, z: 1, [delta.axis]: delta.scale ?? 1 };
  if (mode === 'form') {
    const dimensions = sceneNodeDimensions(root);
    if (!dimensions) throw new Error('Form needs a mesh, sprite plane, screen, panel, area or collider');
    const field = delta.axis === 'z' ? 'height' : delta.axis === 'y' ? 'depth' : 'width';
    const volume = root.mesh || root.spritePlane || root.projector || root.terminal || root.panel || root.area || root.physics;
    const minimum = !root.mesh && volume.shape === 'capsule' && field === 'height' ? dimensions.width : 1;
    const vector = delta.axis === 'z' ? [0, 1, 0] : delta.axis === 'y' ? [0, 0, 1] : [1, 0, 0];
    const nativeDirection = rotateQuaternion(vector, modelOrientation(sceneNodeSupportsTilt(root) ? root : { angle: root.angle }));
    const direction = { x: nativeDirection[0], y: nativeDirection[2], z: nativeDirection[1] };
    const centre = root.x * direction.x + root.y * direction.y + (rootZ + dimensions.height / 2) * direction.z;
    const formed = formDrag({ centre, size: dimensions[field], amount: delta.amount || 0,
      side: delta.side ?? 1, symmetric: Boolean(delta.symmetric), grid, min: minimum, max: 4096 });
    factors = { x: 1, y: 1, z: 1, [delta.axis || 'x']: formed.size / dimensions[field] };
    const resized = structuredClone(root);
    resizeNode(resized, root, factors);
    const resizedDimensions = sceneNodeDimensions(resized);
    // A plane, screen or projector has no depth of its own: the gizmo still offers the face, but
    // dragging it must not slide the node sideways as if it were resized.
    if (!resizedDimensions || resizedDimensions[field] === dimensions[field]) return [...ids];
    const nextHeight = resizedDimensions.height;
    shift.x = direction.x * formed.shift;
    shift.y = direction.y * formed.shift;
    shift.z = direction.z * formed.shift + (dimensions.height - nextHeight) / 2;
  }
  if (mode === 'move' && !shift.x && !shift.y && !shift.z
    || mode === 'rotate' && !degrees
    || mode === 'scale' && factors.x === 1 && factors.y === 1 && factors.z === 1) return [...ids];
  for (const base of before) {
    const node = scene.entities.find(item => item.id === base.id);
    if (!node) throw new Error('A node in the transformed branch no longer exists');
    if (mode === 'move' || mode === 'form') {
      node.x = base.x + shift.x; node.y = base.y + shift.y;
      if (shift.z || base.elevation !== undefined) node.elevation = (base.elevation || 0) + shift.z;
      if (base.z !== undefined) node.z = base.z + shift.z;
      if (mode === 'form' && base.id === id) resizeNode(node, base, factors);
    } else if (mode === 'rotate') {
      const basePivot = sceneNodePivot(base), offset = basePivot.z - (base.z ?? base.elevation ?? 0);
      const position = rotateQuaternion([base.x - pivot.x, basePivot.z - pivot.z, base.y - pivot.y], turn);
      node.x = pivot.x + position[0]; node.y = pivot.y + position[2];
      const z = pivot.z + position[1] - offset;
      if (z !== (base.z ?? base.elevation ?? 0) || base.elevation !== undefined) {
        node.elevation = (base.elevation || 0) + z - (base.z ?? base.elevation ?? 0);
      }
      if (base.z !== undefined) node.z = z;
      Object.assign(node, modelPoseFromOrientation(multiplyQuaternion(turn, modelOrientation(base))));
      delete node.rotation;
    } else {
      node.x = root.x + (base.x - root.x) * factors.x;
      node.y = root.y + (base.y - root.y) * factors.y;
      const z = rootZ + ((base.z ?? base.elevation ?? 0) - rootZ) * factors.z;
      if (z !== (base.z ?? base.elevation ?? 0) || base.elevation !== undefined) {
        node.elevation = (base.elevation || 0) + z - (base.z ?? base.elevation ?? 0);
      }
      if (base.z !== undefined) node.z = z;
      resizeNode(node, base, factors);
    }
  }
  // A generated shape is measured from the geometry above it, so resizing that geometry resizes
  // the shape: leaving the stored size alone drew a bounding box the wrong size after a scale,
  // and a box collider that no longer matched the model it was generated from.
  if (mode === 'scale' || mode === 'form') for (const item of scene.entities) {
    if (!item.collision || !ids.has(item.parentId)) continue;
    // Scale resizes every selected branch, but Form only forms the primary node: a child's
    // shape must not grow with a resize its own geometry never saw.
    if (mode === 'form' && item.parentId !== id) continue;
    item.collision.width = Math.min(65536, Math.max(.1, item.collision.width * factors.x));
    item.collision.height = Math.min(65536, Math.max(.1, item.collision.height * factors.z));
    item.collision.depth = Math.min(65536, Math.max(.1, item.collision.depth * factors.y));
  }
  for (const source of baseline.joints || []) {
    if (!jointWithin(source, ids)) continue;
    const joint = (scene.joints || []).find(item => item.id === source.id);
    if (!joint || !source.anchor) continue;
    const anchor = source.anchor, x = anchor.x - root.x, y = anchor.y - root.y, z = (anchor.z || 0) - rootZ;
    if (mode === 'move' || mode === 'form') {
      joint.anchor = { x: anchor.x + shift.x, y: anchor.y + shift.y, z: (anchor.z || 0) + shift.z };
    } else if (mode === 'scale') {
      joint.anchor = { x: root.x + x * factors.x, y: root.y + y * factors.y, z: rootZ + z * factors.z };
    } else {
      const point = rotateQuaternion([anchor.x - pivot.x, (anchor.z || 0) - pivot.z, anchor.y - pivot.y], turn);
      joint.anchor = { x: pivot.x + point[0], y: pivot.y + point[2], z: pivot.z + point[1] };
      if (source.axis) {
        const axis = rotateQuaternion([source.axis.x, source.axis.z, source.axis.y], turn);
        joint.axis = { x: axis[0], y: axis[2], z: axis[1] };
      }
    }
  }
  return before.map(node => node.id);
}
