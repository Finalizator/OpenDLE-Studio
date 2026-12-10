import test from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-compat';
import { ShapeUtils, Vector2 } from 'three';
import { createPhysics } from '../shared/physics.js';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { encodeGLB, meshGLB } from '../shared/gltf.js';
import { holdModelPayload } from '../shared/model-payload.js';
import { collisionPhysics } from '../shared/scene-nodes.js';

await R.init();
const triangulate = (outer, holes) => ShapeUtils.triangulateShape(outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));

/**
 * A dense model asset: an `n × n` grid of quads in the XZ plane, `n × n` model units across, which
 * at the default 32 units a model unit is a couple of metres — a prop, not scenery.
 */
function denseModelAsset(n) {
  const positions = [], indices = [];
  for (let row = 0; row <= n; row++) for (let column = 0; column <= n; column++) {
    positions.push(column / n, 0, row / n);
  }
  for (let row = 0; row < n; row++) for (let column = 0; column < n; column++) {
    const at = row * (n + 1) + column;
    indices.push(at, at + n + 1, at + 1, at + 1, at + n + 1, at + n + 2);
  }
  const vertex = new Float32Array(positions), order = new Uint32Array(indices);
  const binary = new Uint8Array(vertex.byteLength + order.byteLength);
  binary.set(new Uint8Array(vertex.buffer), 0); binary.set(new Uint8Array(order.buffer), vertex.byteLength);
  const json = {
    asset: { version: '2.0', generator: 'OpenDLE collider fixture' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertex.length / 3, type: 'VEC3',
        min: [-.001, 0, -.001], max: [1.001, 0, 1.001] },
      { bufferView: 1, componentType: 5125, count: order.length, type: 'SCALAR' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: vertex.byteLength },
      { buffer: 0, byteOffset: vertex.byteLength, byteLength: order.byteLength }],
    buffers: [{ byteLength: binary.byteLength }],
  };
  const asset = { id: 'asset_slab', name: 'dense_slab.glb', kind: 'model', format: 'glb', file: 'dense-slab.glb',
    modelBounds: { min: [0, 0, 0], max: [1, 0, 1], size: [1, 0, 1] }, animations: [] };
  holdModelPayload(asset, encodeGLB(json, binary));
  return asset;
}

test('a dense prop becomes several colliders, and the player still stands on it', t => {
  const project = createProject();
  project.events = [];
  const asset = denseModelAsset(60); // 7,200 triangles: over the trimesh budget
  project.assets = [...(project.assets || []), asset];
  const placed = { id: 'slab', name: 'Slab', type: 'decoration', x: 0, y: 64, angle: 0, elevation: 0,
    modelAsset: asset.id, modelScale: 32,
    physics: { body: 'fixed', shape: 'model', modelCollision: 'trimesh', width: 32, height: 8, depth: 32, radius: 16,
      mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true } };
  project.map.entities.push(placed);
  validateProject(project);
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  // The note is how a mapper learns the collider is an approximation rather than their own mesh.
  assert.equal(state.physics.collisionNotes().length, 1, JSON.stringify(state.physics.collisionNotes()));
  assert.match(state.physics.collisionNotes()[0], /7200-face.*convex parts/);
  // Dropped onto it, the player comes to rest on the slab rather than falling through to the floor.
  state.player.x = placed.x; state.player.y = placed.y; state.player.z = 200;
  state.physics.teleport('player', placed.x, placed.y, 200);
  for (let frame = 0; frame < 150; frame++) stepRuntime(project, state, 1 / 60, new Set());
  const floor = project.map.sectors[0]?.floorHeight ?? 0;
  assert.ok(state.player.z > floor + 4, `the player stayed above the floor (z=${Math.round(state.player.z)})`);
  assert.ok(state.physics.grounded, 'and is standing on it');
});

test('terrain written in map units keeps its exact surface however detailed it is', t => {
  const project = createProject();
  project.events = [];
  const asset = denseModelAsset(60);
  project.assets = [...(project.assets || []), asset];
  project.map.entities.push({ id: 'hill', name: 'Hill', type: 'decoration', x: 0, y: 64, angle: 0,
    modelAsset: asset.id, modelScale: 1,
    physics: { body: 'fixed', shape: 'model', modelCollision: 'trimesh', walkable: true, width: 16, height: 8,
      depth: 16, radius: 8, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true } });
  validateProject(project);
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  assert.deepEqual(state.physics.collisionNotes(), [], 'nothing was approximated');
});

test('a generated collider is built from its own simplified mesh, not from the model it draws', t => {
  const project = createProject();
  project.events = [];
  const drawn = denseModelAsset(60);
  // The collider is a single flat plate high above the object's own surface: if the body read the
  // model instead, the player would land on the model.
  const plate = { id: 'asset_plate', name: 'plate.glb', kind: 'model', format: 'glb', file: 'plate.glb', animations: [] };
  holdModelPayload(plate, meshGLB({ positions: new Float32Array([-2, 1, -2, 2, 1, -2, 2, 1, 2, -2, 1, 2]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }));
  project.assets = [...(project.assets || []), drawn, plate];
  project.map.entities.push({ id: 'slab', name: 'Slab', type: 'decoration', x: 0, y: 64, angle: 0, modelAsset: drawn.id,
    modelScale: 32, physics: { body: 'fixed', shape: 'model', modelCollision: 'trimesh', collisionAsset: plate.id,
      width: 32, height: 8, depth: 32, radius: 16, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true } });
  validateProject(project);
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  t.after(() => state.physics.dispose());
  // Inside the room, above the plate: a trimesh is two-sided, and a player whose head is through
  // the ceiling is pushed out of it instead of falling.
  state.player.x = 0; state.player.y = 64; state.player.z = 60;
  state.physics.teleport('player', 0, 64, 60);
  for (let frame = 0; frame < 180; frame++) stepRuntime(project, state, 1 / 60, new Set());
  // The plate is one model unit up, which at 32 units a unit is 32 above the floor — the drawn
  // model's own surface is at the floor, so landing there would mean the body ignored the asset.
  assert.ok(Math.abs(state.player.z - 32) <= 4, `the player stands on the plate (z=${Math.round(state.player.z)})`);
});

test('a collision node hands its simplified mesh to the body it makes', () => {
  const entities = [
    { id: 'parent', name: 'Car', type: 'decoration', x: 0, y: 0, modelAsset: 'asset_car' },
    { id: 'shape', name: 'Collision shape', type: 'decoration', parentId: 'parent', collision: { mode: 'trimesh', body: 'fixed',
      asset: 'asset_simplified', faces: { from: 184570, to: 18457 }, width: 100, height: 100, depth: 100 } },
  ];
  const config = collisionPhysics(entities, entities[1]);
  assert.equal(config.modelCollision, 'trimesh');
  assert.equal(config.collisionAsset, 'asset_simplified');
  const exact = collisionPhysics([entities[0], { ...entities[1], collision: { ...entities[1].collision, asset: undefined } }],
    { ...entities[1], collision: { ...entities[1].collision, asset: undefined } });
  assert.equal(exact.collisionAsset, undefined, 'an exact collider names no separate mesh');
});
