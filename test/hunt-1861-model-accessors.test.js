import test from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-compat';
import { ShapeUtils, Vector2 } from 'three';
import { bundleModel, encodeGLB } from '../shared/gltf.js';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime } from '../shared/runtime.js';
import { createPhysics } from '../shared/physics.js';
import { modelAssetTriangles } from '../shared/model-geometry.js';

await R.init();
const triangulate = (outer, holes) => ShapeUtils.triangulateShape(
  outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));

function documentFor(bytes, accessor, primitive = {}) {
  return {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: bytes.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: bytes.byteLength }],
    accessors: [{ bufferView: 0, type: 'VEC3', componentType: 5126, ...accessor }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, ...primitive }] }],
  };
}

async function colliderFor(t, json, bytes) {
  const file = new File([encodeGLB(json, bytes)], 'surface.glb');
  const { asset } = await bundleModel(file, [file], 'surface');
  const project = createProject(); project.events = []; project.assets = [asset];
  Object.assign(project.map.entities[1], {
    modelAsset: asset.id, modelScale: 64, angle: 0, z: 64,
    physics: { body: 'fixed', shape: 'model', modelCollision: 'trimesh', width: 24, height: 32,
      depth: 24, radius: 12, mass: 1, friction: .7, restitution: 0, sensor: false, lockRotation: true },
  });
  validateProject(project);
  const state = createRuntime(project);
  const physics = createPhysics(project, state, R, triangulate);
  t.after(() => physics.dispose());
  const collider = physics.bodies.get('pickup').collider(0);
  const hit = (x, y) => collider.castRay(new R.Ray({ x: 2.5 + x, y: 1 + y, z: -1 }, { x: 0, y: 0, z: 1 }), 2, true);
  return { asset, hit };
}

test('normalized mesh positions collide at the rendered size, not the integer storage size', async t => {
  const positions = new Int16Array([0, 0, 0, 32767, 0, 0, 0, 32767, 0]);
  const bytes = new Uint8Array(positions.buffer);
  const json = documentFor(bytes, {
    count: 3, componentType: 5122, normalized: true, min: [0, 0, 0], max: [32767, 32767, 0],
  });
  json.extensionsRequired = ['KHR_mesh_quantization'];
  const { hit } = await colliderFor(t, json, bytes);
  assert.equal(hit(2, 2), -1, 'a ray outside the rendered unit triangle must not hit an enormous invisible collider');
  assert.ok(Math.abs(hit(.25, .25) - 1) < 1e-6, 'the rendered triangle remains solid');
});

test('sparse mesh positions produce the same real collider as their dense geometry', async t => {
  const bytes = new Uint8Array(40);
  bytes.set([0, 1, 2]);
  bytes.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), 4);
  const json = documentFor(bytes, { count: 3, min: [0, 0, 0], max: [1, 1, 0] });
  delete json.accessors[0].bufferView;
  json.bufferViews = [{ buffer: 0, byteLength: 3 }, { buffer: 0, byteOffset: 4, byteLength: 36 }];
  json.accessors[0].sparse = {
    count: 3, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 1 },
  };
  const { hit } = await colliderFor(t, json, bytes);
  assert.ok(Math.abs(hit(.25, .25) - 1) < 1e-6, 'sparse accessor overrides must form the visible triangle, not a collapsed point');
});

test('triangle strips and fans retain all their faces in real model collision', async t => {
  for (const mode of [5, 6]) for (const indexed of [false, true]) {
    const positions = new Float32Array(mode === 5
      ? [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]
      : [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const bytes = new Uint8Array(positions.byteLength + (indexed ? 8 : 0));
    bytes.set(new Uint8Array(positions.buffer));
    const json = documentFor(bytes, { count: 4, min: [0, 0, 0], max: [1, 1, 0] }, { mode });
    json.bufferViews[0].byteLength = positions.byteLength;
    if (indexed) {
      bytes.set(new Uint8Array(new Uint16Array([0, 1, 2, 3]).buffer), positions.byteLength);
      json.bufferViews.push({ buffer: 0, byteOffset: positions.byteLength, byteLength: 8 });
      json.accessors.push({ bufferView: 1, type: 'SCALAR', componentType: 5123, count: 4 });
      json.meshes[0].primitives[0].indices = 1;
    }
    const { asset, hit } = await colliderFor(t, json, bytes);
    assert.ok(Math.abs(hit(.75, .75) - 1) < 1e-6, `mode ${mode}, indexed=${indexed}: the second visible face remains solid`);
    const triangles = modelAssetTriangles(asset);
    assert.deepEqual([...triangles.indices], mode === 5 ? [0, 1, 2, 2, 1, 3] : [0, 1, 2, 0, 2, 3]);
  }
});

// A scanned chapel is 10.8 million accessor entries in 120 accessors and only 77 MB of geometry.
// Import used to refuse it — and three other real scenes in Projects/AssetLib — because it budgeted
// the *number* of entries rather than the memory they describe.
test('a model is limited by the geometry it declares, not by how many accessors it is split into', async () => {
  const { validateModelDocument } = await import('../shared/gltf.js');
  const many = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    // Accessors with no buffer view describe zeroed data: cheap, but 8.5 million entries of it.
    accessors: Array.from({ length: 17 }, () => ({ type: 'SCALAR', componentType: 5123, count: 500000 })),
    meshes: [{ primitives: [{ attributes: {} }] }] };
  assert.doesNotThrow(() => validateModelDocument(many), 'the entry count alone must not refuse a model');

  const absurd = { ...many, accessors: [{ type: 'SCALAR', componentType: 5123, count: 60 * 1000 * 1000 }] };
  assert.throws(() => validateModelDocument(absurd), /Invalid model accessor count/,
    'a single accessor past the ceiling is still refused');
});
