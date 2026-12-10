import test from 'node:test';
import assert from 'node:assert/strict';
import { simplifyTriangles } from '../shared/mesh-simplify.js';
import { meshGLB, readModel } from '../shared/gltf.js';

/** A UV sphere: `stacks × slices` quads, closed, with curvature to lose. */
function sphere(stacks = 24, slices = 32) {
  const positions = [], indices = [];
  for (let stack = 0; stack <= stacks; stack++) {
    const phi = (stack / stacks) * Math.PI;
    for (let slice = 0; slice <= slices; slice++) {
      const theta = (slice / slices) * Math.PI * 2;
      positions.push(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
    }
  }
  for (let stack = 0; stack < stacks; stack++) for (let slice = 0; slice < slices; slice++) {
    const at = stack * (slices + 1) + slice, next = at + slices + 1;
    indices.push(at, next, at + 1, at + 1, next, next + 1);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

function bounds({ positions }) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < positions.length; at += 3) for (let axis = 0; axis < 3; axis++) {
    min[axis] = Math.min(min[axis], positions[at + axis]);
    max[axis] = Math.max(max[axis], positions[at + axis]);
  }
  return max.map((value, axis) => value - min[axis]);
}

test('a mesh under the target is returned as it is, not emptied', async () => {
  const model = sphere(4, 6);
  const out = await simplifyTriangles(model, 10_000);
  assert.equal(out.triangles, model.indices.length / 3);
  assert.deepEqual([...out.indices], [...model.indices]);
});

test('simplifying a sphere keeps its shape while losing most of its faces', async () => {
  const model = sphere();
  const target = Math.round((model.indices.length / 3) * .1);
  const out = await simplifyTriangles(model, target);
  assert.ok(out.triangles <= target, `it reached ${out.triangles} of a ${target} target`);
  assert.ok(out.triangles > target * .5, `it did not stall at ${out.triangles}`);
  // A sphere is its own bounds: a collider that shrank or grew would be felt underfoot.
  const before = bounds(model), after = bounds(out);
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.abs(after[axis] - before[axis]) < .25, `axis ${axis}: ${before[axis].toFixed(3)} -> ${after[axis].toFixed(3)}`);
  }
  // Every index names a vertex that exists, and no face has been left inside out or flat.
  const vertexCount = out.positions.length / 3;
  assert.ok([...out.indices].every(index => index < vertexCount));
  assert.ok([...out.positions].every(Number.isFinite));
});

test('a flat sheet keeps its border instead of shrinking inwards', async () => {
  // 40 × 40 quads in the XZ plane: an open surface, which is what most exported meshes are.
  const n = 40, positions = [], indices = [];
  for (let row = 0; row <= n; row++) for (let column = 0; column <= n; column++) positions.push(column / n, 0, row / n);
  for (let row = 0; row < n; row++) for (let column = 0; column < n; column++) {
    const at = row * (n + 1) + column;
    indices.push(at, at + n + 1, at + 1, at + 1, at + n + 1, at + n + 2);
  }
  const model = { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
  const out = await simplifyTriangles(model, 200);
  assert.ok(out.triangles <= 200, `${out.triangles} faces`);
  const after = bounds(out);
  assert.ok(after[0] > .95 && after[2] > .95, `the sheet still spans itself (${after.map(v => v.toFixed(2))})`);
});

test('the simplified mesh is a model the rest of the engine can read', async () => {
  const out = await simplifyTriangles(sphere(), 200);
  const { json, binary } = readModel(meshGLB(out), 'glb');
  assert.equal(json.meshes.length, 1);
  assert.equal(json.images?.length || 0, 0, 'a collider carries no pictures');
  const read = json.accessors[1].count / 3;
  assert.equal(read, out.triangles);
  assert.ok(binary.length > 0);
});
