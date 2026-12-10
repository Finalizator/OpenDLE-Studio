import test from 'node:test';
import assert from 'node:assert/strict';
import { modelColliderShapes, CHUNK_TRIANGLES, TRIMESH_TRIANGLE_BUDGET } from '../shared/model-collider.js';

/** A grid of `n × n` quads, 2n² triangles, one model unit across in the XZ plane and one tall. */
function grid(n) {
  const positions = [], indices = [];
  for (let row = 0; row <= n; row++) for (let column = 0; column <= n; column++) {
    positions.push(column / n - .5, (row % 2) * .1, row / n - .5);
  }
  for (let row = 0; row < n; row++) for (let column = 0; column < n; column++) {
    const at = row * (n + 1) + column;
    indices.push(at, at + 1, at + n + 1, at + 1, at + n + 2, at + n + 1);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

test('a small model keeps its exact trimesh, at the scale the collider needs', () => {
  const model = grid(4); // 32 triangles
  const built = modelColliderShapes(model, { scale: 2, mode: 'trimesh' });
  assert.equal(built.exact, true);
  assert.equal(built.shapes.length, 1);
  assert.equal(built.shapes[0].kind, 'trimesh');
  assert.deepEqual(built.shapes[0].indices, model.indices);
  // Positions arrive in physics space: the collider's own units, not the model's.
  assert.ok(Math.abs(built.shapes[0].points[0] - model.positions[0] * 2) < 1e-6);
});

test('a detailed model becomes convex parts instead of one trimesh', () => {
  const model = grid(60); // 7,200 triangles, over the budget
  assert.ok(7200 > TRIMESH_TRIANGLE_BUDGET);
  const built = modelColliderShapes(model, { scale: 1, mode: 'trimesh' });
  assert.equal(built.exact, false);
  assert.ok(built.shapes.length > 1, `it was split into ${built.shapes.length}`);
  assert.ok(built.shapes.every(shape => shape.kind === 'hull' && shape.points.length >= 8 * 3));
  // Every vertex of the model is still in some part: the collider covers the mesh it replaced.
  const covered = new Set();
  for (const shape of built.shapes) {
    for (let at = 0; at < shape.points.length; at += 3) {
      covered.add(`${shape.points[at].toFixed(4)},${shape.points[at + 1].toFixed(4)},${shape.points[at + 2].toFixed(4)}`);
    }
  }
  const total = model.positions.length / 3;
  assert.equal(covered.size, total);
});

test('an exported terrain keeps its exact triangles however detailed it is', () => {
  const built = modelColliderShapes(grid(60), { scale: 1, mode: 'trimesh', walkable: true });
  assert.equal(built.exact, true);
  assert.equal(built.shapes[0].kind, 'trimesh');
});

test('a convex collider and an unreadable mesh both answer one shape, or none', () => {
  const hull = modelColliderShapes(grid(60), { scale: 1, mode: 'convex' });
  assert.deepEqual([hull.shapes.length, hull.shapes[0].kind, hull.exact], [1, 'hull', false]);
  assert.deepEqual(modelColliderShapes(null, { mode: 'trimesh' }), { shapes: [], exact: false, parts: 0 });
  assert.deepEqual(modelColliderShapes({ positions: new Float32Array() }, { mode: 'trimesh' }),
    { shapes: [], exact: false, parts: 0 });
});

test('scenery over the budget keeps its exact triangles, in chunks a move can afford', () => {
  // Ten map units of extent is the line between a prop and scenery; 100 is a village-sized model.
  const model = grid(60);
  const built = modelColliderShapes(model, { scale: 100, mode: 'trimesh' });
  assert.equal(built.exact, true);
  assert.ok(built.shapes.every(shape => shape.kind === 'trimesh'));
  assert.ok(built.shapes.every(shape => shape.indices.length / 3 <= CHUNK_TRIANGLES));
  // The chunks together are the whole mesh, vertex for vertex and triangle for triangle.
  const drawn = new Set();
  for (const shape of built.shapes) for (const index of shape.indices) drawn.add(index);
  assert.equal(drawn.size, model.positions.length / 3);
  assert.equal(built.shapes.reduce((sum, shape) => sum + shape.indices.length, 0), model.indices.length);
});
