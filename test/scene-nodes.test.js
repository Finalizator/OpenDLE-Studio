import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { rotationDetent } from '../shared/gizmo-math.js';
import { newScene, addSceneObject, setSceneObjectAsset, addSceneObjectFromAsset } from '../shared/scenes.js';
import { SCENE_NODE_TYPES, createSceneNode, sceneNodeDimensions, sceneNodeLabel, sceneNodeSupportsTilt, transformSceneNodes,
  addCollisionNode, applyCollisionNodes } from '../shared/scene-nodes.js';
import { createProject, validateProject } from '../shared/project.js';
import { encodeGLB, dataURI } from '../shared/gltf.js';
import { modelOrientation, modelPoseFromOrientation, rotateQuaternion, multiplyQuaternion, axisRotation } from '../shared/entity-visuals.js';

test('node-editor pointer previews honor Alt movement precision and absolute 45-degree rotation detents', () => {
  const source = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  const start = source.indexOf('  function previewTransform('), end = source.indexOf('\n  function localPoint(', start);
  assert.ok(start >= 0 && end > start);
  const baseline = newScene('Precision'), root = createSceneNode(baseline, 'box', { x: 3, y: 5, angle: 17 });
  let delta = { x: .125, y: 0 };
  const context = {
    structuredClone, transformSceneNodes, sceneNodeDimensions, rotationDetent, GRID: 32, previewScene: null,
    dom: { transformReadout: { hidden: true, textContent: '' } },
    state: { snap: true, view3d: true }, view3d: { transformDelta: () => ({ ...delta }) },
    sync3d() {}, draw() {}, cancelTransform() { throw new Error('Unexpected transform cancellation'); },
    callbacks: { status(message) { throw new Error(message); } },
    drag: { id: root.id, baseline, mode: 'move', spatial: {}, startX: 0, startY: 0 },
    event: { clientX: 5, clientY: 5, altKey: true },
  };
  const preview = () => runInNewContext(`${source.slice(start, end)}\npreviewTransform(event, drag);`, context);
  preview();
  assert.equal(context.previewScene.entities[0].x, 3.125);
  assert.equal(context.dom.transformReadout.hidden, false);
  assert.equal(context.dom.transformReadout.textContent, 'Position 3.13, 5, 0');
  context.event.altKey = false; preview();
  assert.equal(context.previewScene.entities[0].x, 0, 'releasing Alt immediately restores grid snapping');
  context.drag.mode = 'rotate'; delta = { axis: 'z', angle: 26 }; preview();
  assert.ok(Math.abs(context.previewScene.entities[0].angle - 45) < 1e-8);
  context.event.ctrlKey = true; preview();
  assert.ok(Math.abs(context.previewScene.entities[0].angle - 43) < 1e-8, 'Ctrl bypasses the rotation detent');
  context.event.ctrlKey = false; delta.angle = 10.5; preview();
  assert.ok(Math.abs(context.previewScene.entities[0].angle - 27.5) < 1e-8, 'other angles remain free with grid enabled');
});

test('node catalog creates independent, useful component presets', () => {
  const scene = newScene('Components');
  assert.ok(SCENE_NODE_TYPES.length >= 20);
  for (const kind of SCENE_NODE_TYPES) {
    const node = createSceneNode(scene, kind.id);
    assert.ok(node.name);
    assert.equal(sceneNodeLabel(node).length > 0, true);
    const project = createProject('Catalog');
    project.scenes = [{ ...scene, entities: [structuredClone(node)] }];
    validateProject(project);
  }
  const sprite = createSceneNode(scene, 'sprite');
  sprite.spritePlane.width = 100;
  assert.equal(createSceneNode(scene, 'sprite').spritePlane.width, 64);
  assert.throws(() => createSceneNode(scene, 'invented'), /Unknown scene node/);
});

test('form follows a rotated mesh face while keeping its opposite face pinned', () => {
  const scene = newScene('Rotated');
  const node = createSceneNode(scene, 'box', { angle: 90 });
  const before = structuredClone(scene);
  transformSceneNodes(scene, before, node.id, 'form', { axis: 'x', side: 1, amount: 32 });
  assert.ok(Math.abs(node.x) < 1e-8);
  assert.equal(node.y, 16);
  assert.equal(node.y - node.mesh.width / 2, -32);
});

test('tilt tools are limited to node kinds with actual runtime orientation support', () => {
  const scene = newScene('Rotation support');
  for (const kind of ['box', 'sprite', 'projector', 'terminal', 'node3d', 'body']) {
    assert.equal(sceneNodeSupportsTilt(createSceneNode(scene, kind)), true, kind);
  }
  for (const kind of ['panel', 'area', 'billboard', 'enemy']) {
    const node = createSceneNode(scene, kind);
    assert.equal(sceneNodeSupportsTilt(node), false, kind);
    assert.throws(() => transformSceneNodes(scene, structuredClone(scene), node.id, 'rotate',
      { axis: 'x', angle: 30 }), /yaw rotation only/);
  }
  assert.equal(sceneNodeSupportsTilt({ modelAsset: 'model', type: 'enemy' }), true);
  assert.equal(sceneNodeSupportsTilt({ spritePlane: { billboard: true } }), false);
});

function branch() {
  const scene = newScene('Branch');
  const root = createSceneNode(scene, 'box', { x: 17, y: 25, elevation: 16 });
  const child = createSceneNode(scene, 'sprite', { parentId: root.id, x: 81, y: 25, elevation: 48 });
  const other = addSceneObject(scene, { x: -40, y: 11 });
  return { scene, root, child, other, baseline: structuredClone(scene) };
}

test('node translation snaps changed axes only and previews never accumulate', () => {
  const { scene, root, child, other, baseline } = branch();
  transformSceneNodes(scene, baseline, root.id, 'move', { x: 40, z: 32 }, 32);
  assert.deepEqual([root.x, root.y, root.elevation], [64, 25, 64]);
  assert.deepEqual([child.x, child.y, child.elevation], [128, 25, 96]);
  transformSceneNodes(scene, baseline, root.id, 'move', { x: 40, z: 32 }, 32);
  assert.deepEqual([root.x, root.y, root.elevation], [64, 25, 64]);
  assert.deepEqual(other, baseline.entities[2]);
  assert.equal(baseline.entities[0].x, 17);
});

test('multi-node transforms include selected branches only once and share the primary pivot', () => {
  const { scene, root, child, other, baseline } = branch();
  const selected = [root.id, child.id, other.id];
  transformSceneNodes(scene, baseline, root.id, 'move', { x: 16 }, 0, selected);
  assert.equal(root.x, baseline.entities[0].x + 16);
  assert.equal(child.x, baseline.entities[1].x + 16);
  assert.equal(other.x, baseline.entities[2].x + 16);
  transformSceneNodes(scene, baseline, root.id, 'scale', { scale: 2 }, 0, selected);
  assert.equal(child.x, root.x + (baseline.entities[1].x - root.x) * 2);
  assert.equal(other.x, root.x + (baseline.entities[2].x - root.x) * 2);
  assert.throws(() => transformSceneNodes(scene, baseline, root.id, 'form', { axis: 'x', amount: 8 }, 0, selected),
    /one node/);
});

test('scene yaw and uniform scale carry child positions and visual dimensions', () => {
  const { scene, root, child, baseline } = branch();
  transformSceneNodes(scene, baseline, root.id, 'rotate', { angle: 90 });
  assert.ok(Math.abs(child.x - root.x) < 1e-8);
  assert.equal(child.y, 89);
  assert.equal(child.angle, 90);
  transformSceneNodes(scene, baseline, root.id, 'scale', { scale: 2 });
  assert.deepEqual([child.x, child.y, child.elevation], [145, 25, 80]);
  assert.equal(root.mesh.width, 128);
  assert.equal(child.spritePlane.height, 128);
});

test('arbitrary branch rotations preserve each child orientation instead of adding Euler angles', () => {
  const { scene, root, child, baseline } = branch();
  Object.assign(root, { angle: 35, modelTilt: { pitch: 20, roll: 15 } });
  Object.assign(child, { angle: -50, modelTilt: { pitch: 10, roll: -25 } });
  Object.assign(baseline, structuredClone(scene));
  const turn = axisRotation([1, 0, 0], 40);
  const expected = multiplyQuaternion(turn, modelOrientation(child));
  transformSceneNodes(scene, baseline, root.id, 'rotate', { axis: 'x', angle: 40 });
  const actual = modelOrientation(child);
  for (const point of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    const a = rotateQuaternion(point, actual), b = rotateQuaternion(point, expected);
    for (let index = 0; index < 3; index++) assert.ok(Math.abs(a[index] - b[index]) < 1e-8);
  }
  const next = structuredClone(scene), target = root.modelTilt.pitch + 10;
  transformSceneNodes(scene, next, root.id, 'rotate', { axis: 'x', angle: 10, local: true });
  assert.ok(Math.abs(root.modelTilt.pitch - target) < 1e-7);
});

test('pose decomposition round trips yaw, pitch and roll including a vertical pose', () => {
  for (const pose of [
    { angle: 30, modelTilt: { pitch: 20, roll: 60 } },
    { angle: -120, modelTilt: { pitch: 90, roll: 25 } },
    { angle: 179, modelTilt: { pitch: -85, roll: -170 } },
  ]) {
    const q = modelOrientation(pose), recovered = modelOrientation(modelPoseFromOrientation(q));
    for (const point of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
      const a = rotateQuaternion(point, q), b = rotateQuaternion(point, recovered);
      for (let index = 0; index < 3; index++) assert.ok(Math.abs(a[index] - b[index]) < 1e-7);
    }
  }
});

test('forming a tilted surface pins its opposite face in actual runtime orientation', () => {
  const scene = newScene('Tilted');
  const node = createSceneNode(scene, 'box', { angle: 35, modelTilt: { pitch: 30, roll: 15 } });
  const before = structuredClone(scene);
  const q = modelOrientation(node), axis = rotateQuaternion([0, 1, 0], q);
  const pinned = [node.x - axis[0] * 32, node.elevation + 32 - axis[1] * 32, node.y - axis[2] * 32];
  transformSceneNodes(scene, before, node.id, 'form', { axis: 'z', side: 1, amount: 32 });
  const after = [node.x - axis[0] * 48, node.elevation + 48 - axis[1] * 48, node.y - axis[2] * 48];
  for (let index = 0; index < 3; index++) assert.ok(Math.abs(pinned[index] - after[index]) < 1e-7);
});

test('axis scaling changes matching geometry and colliders, not unrelated dimensions', () => {
  const scene = newScene('Body');
  const root = createSceneNode(scene, 'body');
  transformSceneNodes(scene, structuredClone(scene), root.id, 'scale', { scale: 2, axis: 'z' });
  assert.equal(root.mesh.height, 128);
  assert.equal(root.physics.height, 128);
  assert.equal(root.mesh.width, 64);
  assert.equal(root.physics.width, 64);
});

test('scaling spatial media changes their actual radius without unused sprite-scale fields', () => {
  const scene = newScene('Media scale');
  for (const kind of ['sound', 'light']) {
    const node = createSceneNode(scene, kind);
    const radius = node[kind].radius;
    transformSceneNodes(scene, structuredClone(scene), node.id, 'scale', { scale: 2, axis: 'y' });
    assert.equal(node[kind].radius, Math.min(8192, radius * 2));
    assert.equal(node.spriteScale, undefined);
  }
});

test('forming capsule height cannot translate it when already at its minimum diameter', () => {
  const scene = newScene('Capsule');
  const node = createSceneNode(scene, 'area', { area: { shape: 'capsule', radius: 32, height: 64 } });
  const before = structuredClone(scene);
  transformSceneNodes(scene, before, node.id, 'form', { axis: 'z', side: 1, amount: -48 });
  assert.equal(node.area.height, 64);
  assert.equal(node.elevation || 0, before.entities[0].elevation || 0);
});

test('round areas resize their actual radius rather than an unused box field', () => {
  const scene = newScene('Sphere');
  const node = createSceneNode(scene, 'area');
  node.area.shape = 'sphere';
  transformSceneNodes(scene, structuredClone(scene), node.id, 'scale', { scale: 2, axis: 'x' });
  assert.equal(node.area.radius, 128);
  assert.deepEqual(sceneNodeDimensions(node), { width: 256, height: 256, depth: 256 });
});

test('moving an entire jointed branch carries its internal anchors only', () => {
  const { scene, root, child, other } = branch();
  scene.joints = [
    { id: 'inside', a: root.id, b: child.id, anchor: { x: 49, y: 25, z: 32 } },
    { id: 'outside', a: root.id, b: other.id, anchor: { x: 0, y: 0, z: 0 } },
  ];
  transformSceneNodes(scene, structuredClone(scene), root.id, 'move', { x: 16, z: 8 });
  assert.deepEqual(scene.joints[0].anchor, { x: 65, y: 25, z: 40 });
  assert.deepEqual(scene.joints[1].anchor, { x: 0, y: 0, z: 0 });
});

test('form pins the opposite face, including bottom-anchored vertical geometry', () => {
  const scene = newScene('Form');
  const node = createSceneNode(scene, 'box', { elevation: 16 });
  const baseline = structuredClone(scene);
  transformSceneNodes(scene, baseline, node.id, 'form', { axis: 'x', side: 1, amount: 32 });
  assert.equal(node.x - node.mesh.width / 2, -32);
  assert.equal(node.mesh.width, 96);
  transformSceneNodes(scene, baseline, node.id, 'form', { axis: 'z', side: 1, amount: 32 });
  assert.equal(node.elevation, 16);
  assert.equal(node.mesh.height, 96);
  transformSceneNodes(scene, baseline, node.id, 'form', { axis: 'z', side: -1, amount: -16 });
  assert.equal(node.elevation, 0);
  assert.equal(node.elevation + node.mesh.height, 80);
  assert.deepEqual(sceneNodeDimensions(node), { width: 64, height: 80, depth: 64 });
});

test('sound/video drops create real components, and images replace video projection sources', () => {
  const scene = newScene('Media');
  const sound = addSceneObjectFromAsset(scene, { id: 'snd', name: 'Loop', kind: 'sound' });
  assert.equal(sound.sound.assetId, 'snd');
  assert.equal(sound.sound.loop, true);
  const video = addSceneObjectFromAsset(scene, { id: 'vid', name: 'Screen', kind: 'video' });
  assert.equal(video.projector.assetId, 'vid');
  setSceneObjectAsset(scene, video.id, { id: 'img', kind: 'texture', name: 'Image' });
  assert.equal(video.projector.assetId, 'img');
  assert.equal(video.spriteAsset, undefined);
});

test('node tools provide toolbar shortcuts, accessible fields and cancellable local previews', () => {
  const editor = readFileSync(new URL('../public/scene-object-editor.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const tool of ['select', 'move', 'rotate', 'scale', 'form']) assert.ok(html.includes(`data-scene-transform="${tool}"`));
  assert.match(editor, /name\.htmlFor = control\.id/);
  assert.match(editor, /'pointercancel', \(\) => \{ cancelTransform\(\)/);
  assert.match(editor, /dialog\.showModal\(\)/);
  assert.match(editor, /previewScene = draft/);
  assert.match(editor, /Math\.hypot\(dx, dy\) < 3/);
  const picker = readFileSync(new URL('../public/asset-picker.js', import.meta.url), 'utf8');
  assert.match(picker, /if \(event\.target === window\) closeAssetPicker\(\)/);
});

test('forming a face a volume does not have leaves the node where it was', () => {
  for (const kind of ['sprite', 'projector', 'terminal']) {
    const scene = newScene('Flat');
    const node = createSceneNode(scene, kind, { x: 100, y: 100 });
    const before = structuredClone(scene);
    transformSceneNodes(scene, before, node.id, 'form', { axis: 'y', side: 1, amount: 32 });
    assert.deepEqual([node.x, node.y], [100, 100], `${kind} must not slide`);
    assert.deepEqual(sceneNodeDimensions(node), sceneNodeDimensions(before.entities[0]), `${kind} kept its size`);
  }
});

test('scaling a ramp changes its run and width, not an unused sprite scale', () => {
  const scene = newScene('Ramps');
  const ramp = createSceneNode(scene, 'ramp', { x: 0, y: 0 });
  const { length, width } = ramp.ramp;
  transformSceneNodes(scene, structuredClone(scene), ramp.id, 'scale', { scale: 2 });
  assert.equal(ramp.ramp.length, length * 2);
  assert.equal(ramp.ramp.width, width * 2);
  assert.equal(ramp.spriteScale, undefined, 'a ramp is geometry, not a sprite');
  const across = createSceneNode(scene, 'ramp', { x: 0, y: 0 });
  transformSceneNodes(scene, structuredClone(scene), across.id, 'scale', { scale: 3, axis: 'y' });
  assert.equal(across.ramp.width, width * 3);
  assert.equal(across.ramp.length, length);
});

/* --------------------------------------------------------------- collision */

/** A real 4 x 8 x 2 model, so the generated size is measured from geometry and not a guess. */
function modelAsset() {
  const positions = new Float32Array([0, 0, 0, 4, 0, 0, 0, 8, 2]);
  const binary = new Uint8Array(positions.buffer);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [4, 8, 2] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binary.length }],
    buffers: [{ byteLength: binary.length }],
  };
  return { id: 'model_crate', kind: 'model', name: 'crate.glb', format: 'glb', animations: [],
    src: dataURI(encodeGLB(json, binary), 'model/gltf-binary') };
}
const MODEL_ASSET = modelAsset();

test('generating a collision mesh adds a CollisionShape3D child measured from the model', () => {
  const scene = newScene('Solid');
  const model = addSceneObject(scene, { type: 'decoration', name: 'Crate', x: 48, y: -16, modelAsset: MODEL_ASSET.id, modelScale: 10,
    physics: { body: 'dynamic', shape: 'box', width: 8, height: 8, depth: 8, radius: 4, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: false } });
  const shape = addCollisionNode(scene, model.id, { asset: MODEL_ASSET });
  assert.equal(sceneNodeLabel(shape), 'CollisionShape3D');
  assert.equal(shape.parentId, model.id);
  assert.deepEqual([shape.x, shape.y], [model.x, model.y], 'the shape is where the node it belongs to is');
  assert.deepEqual([shape.collision.width, shape.collision.height, shape.collision.depth], [40, 80, 20],
    'model bounds scaled by the node\'s own scale');
  assert.equal(shape.collision.show, false, 'a generated shape is invisible until it is switched on');
  assert.equal(model.physics, undefined, 'the collider moved into the child, it is not in two places');
  assert.throws(() => addCollisionNode(scene, model.id, { asset: MODEL_ASSET }), /already has a collision shape/);
  assert.throws(() => addCollisionNode(scene, shape.id, { asset: MODEL_ASSET }), /cannot have a collision shape/);
  const plain = addSceneObject(scene, { type: 'decoration', name: 'Plain' });
  assert.throws(() => addCollisionNode(scene, plain.id, {}), /no geometry of its own/);
});

test('a generated collision shape is the body its parent gets, and is not an object of its own', () => {
  const scene = newScene('Solid');
  const model = addSceneObject(scene, { type: 'decoration', name: 'Wall', x: 0, y: 0, modelAsset: MODEL_ASSET.id, modelScale: 8 });
  const crate = addSceneObject(scene, { type: 'decoration', name: 'Loose', x: 64, y: 0 });
  const shape = addCollisionNode(scene, model.id, { asset: MODEL_ASSET });
  const runtime = applyCollisionNodes(scene.entities);
  assert.equal(runtime.some(entity => entity.collision), false, 'no shape reaches play as an object');
  const solid = runtime.find(entity => entity.id === model.id);
  assert.equal(solid.physics.shape, 'model');
  assert.equal(solid.physics.modelCollision, 'trimesh');
  assert.equal(solid.physics.body, 'fixed');
  assert.equal(runtime.find(entity => entity.id === crate.id).physics, undefined, 'a node without a shape stays a visual');
  shape.collision.body = 'dynamic';
  const moving = applyCollisionNodes(scene.entities).find(entity => entity.id === model.id);
  assert.equal(moving.physics.modelCollision, 'convex', 'a moving body gets the hull, never a static trimesh');
  assert.equal(moving.physics.body, 'dynamic');
  shape.collision.mode = 'box';
  const boxed = applyCollisionNodes(scene.entities).find(entity => entity.id === model.id);
  assert.equal(boxed.physics.shape, 'box');
  assert.deepEqual([boxed.physics.width, boxed.physics.height, boxed.physics.depth], [32, 64, 16]);
  assert.equal(boxed.physics.modelCollision, undefined);
});

test('a collision shape follows its parent instead of drifting away from it', () => {
  const scene = newScene('Solid');
  const model = addSceneObject(scene, { type: 'decoration', name: 'Wall', x: 64, y: 64, modelAsset: MODEL_ASSET.id });
  const shape = addCollisionNode(scene, model.id, { asset: MODEL_ASSET });
  const baseline = structuredClone(scene);
  assert.throws(() => transformSceneNodes(scene, baseline, shape.id, 'move', { x: 32 }), /move the node it belongs to/);
  transformSceneNodes(scene, baseline, model.id, 'move', { x: 96, y: 32 }, 32);
  assert.deepEqual([model.x, model.y, shape.x, shape.y], [160, 96, 160, 96], 'the branch moves together');
});

test('projects accept a generated collision shape and refuse the shapes that cannot work', () => {
  const scene = newScene('Solid');
  const model = addSceneObject(scene, { type: 'decoration', name: 'Wall', x: 0, y: 0, modelAsset: MODEL_ASSET.id });
  addCollisionNode(scene, model.id, { asset: MODEL_ASSET });
  const project = createProject('Collision');
  project.assets = [structuredClone(MODEL_ASSET)];
  project.scenes = [scene];
  validateProject(project);
  const broken = structuredClone(project);
  broken.scenes[0].entities[1].collision.mode = 'nonsense';
  assert.throws(() => validateProject(broken), /Invalid collision shape mode/);
  const floating = structuredClone(project);
  delete floating.scenes[0].entities[1].parentId;
  assert.throws(() => validateProject(floating), /needs a parent node/);
  const movingMesh = structuredClone(project);
  movingMesh.scenes[0].entities[1].collision.body = 'dynamic';
  assert.throws(() => validateProject(movingMesh), /cannot be a trimesh/);
});

test('a generated shape keeps the body the object already had and cannot be a moving trimesh', () => {
  const scene = newScene('Bodies');
  const falling = addSceneObject(scene, { type: 'decoration', name: 'Crate', x: 0, y: 0, modelAsset: MODEL_ASSET.id,
    physics: { body: 'dynamic', shape: 'box', width: 8, height: 8, depth: 8, radius: 4, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: false } });
  const shape = addCollisionNode(scene, falling.id, { asset: MODEL_ASSET });
  assert.equal(shape.collision.body, 'dynamic', 'a crate that falls does not become a wall');
  assert.equal(shape.collision.mode, 'convex', 'and a moving body gets the hull, not a trimesh');
  validateProject(Object.assign(createProject('Bodies'), { assets: [MODEL_ASSET], scenes: [{ ...scene }] }));
});

test('forming one node does not resize a sibling child\'s generated shape', () => {
  const scene = newScene('Form');
  const root = addSceneObject(scene, { type: 'decoration', name: 'Root', x: 0, y: 0, mesh: { shape: 'box', width: 64, height: 64, depth: 64, color: '#8aa2c8', opacity: 1 } });
  const child = addSceneObject(scene, { type: 'decoration', name: 'Child', x: 64, y: 0, mesh: { shape: 'box', width: 32, height: 32, depth: 32, color: '#8aa2c8', opacity: 1 }, parentId: root.id });
  const rootShape = addCollisionNode(scene, root.id, {});
  const childShape = addCollisionNode(scene, child.id, {});
  const before = { root: rootShape.collision.width, child: childShape.collision.width };
  transformSceneNodes(scene, structuredClone(scene), root.id, 'form', { axis: 'x', side: 1, amount: 32 });
  assert.notEqual(rootShape.collision.width, before.root, 'the formed node\'s shape follows it');
  assert.equal(childShape.collision.width, before.child, 'a shape under an untouched branch keeps its size');
});

test('a node whose body was switched off stays off, even with a shape still attached', () => {
  const scene = newScene('Off');
  const model = addSceneObject(scene, { type: 'decoration', name: 'Wall', x: 0, y: 0, modelAsset: MODEL_ASSET.id });
  addCollisionNode(scene, model.id, { asset: MODEL_ASSET });
  model.physics = { body: 'none' };
  const runtime = applyCollisionNodes(scene.entities);
  assert.equal(runtime.find(entity => entity.id === model.id).physics.body, 'none',
    'an explicit "no body" beats the shape that is still attached');
});
