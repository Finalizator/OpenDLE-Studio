import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceWaterMesh } from '../shared/reference-water-mesh.js';

const uvAt = point => [point[0] / 64, point[2] / 64];

test('a rectangular StillWater face has the reference 200-by-200 grid', () => {
  const mesh = referenceWaterMesh([[0, 0, 0], [64, 0, 0], [64, 0, 32], [0, 0, 32]], [0, 1, 0], { uvAt });
  assert.equal(mesh.positions.length / 3, 201 * 201);
  assert.equal(mesh.index.length / 3, 200 * 200 * 2);
  assert.deepEqual(mesh.frame.extent, [64, 32]);
  assert.equal(mesh.uvs.length, mesh.positions.length / 3 * 2);
});

test('a sloped triangular face is clipped, welded and keeps its area and winding', () => {
  const mesh = referenceWaterMesh([[0, 0, 0], [8, 8, 0], [0, 0, 8]], [-1, 1, 0], { uvAt, segments: 8 });
  let area = 0;
  for (let i = 0; i < mesh.index.length; i += 3) {
    const [a, b, c] = mesh.index.slice(i, i + 3).map(id => mesh.positions.slice(id * 3, id * 3 + 3));
    const ab = b.map((value, axis) => value - a[axis]), ac = c.map((value, axis) => value - a[axis]);
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const signed = cross.reduce((sum, value, axis) => sum + value * mesh.frame.normal[axis], 0);
    assert.ok(signed < 0);
    area += -signed / 2;
  }
  assert.ok(Math.abs(area - 32 * Math.sqrt(2)) < 1e-8);
  const positions = new Set();
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = mesh.positions.slice(i, i + 3);
    assert.ok(Math.abs(p[0] - p[1]) < 1e-8 && p[0] >= -1e-8 && p[2] >= -1e-8 && p[0] + p[2] <= 8 + 1e-8);
    assert.deepEqual(mesh.uvs.slice(i / 3 * 2, i / 3 * 2 + 2), uvAt(p));
    const key = p.map(value => value.toFixed(7)).join(',');
    assert.ok(!positions.has(key)); positions.add(key);
  }
});

test('invalid grids, nonconvex faces and malformed UVs are rejected', () => {
  const quad = [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4]];
  assert.throws(() => referenceWaterMesh(quad, [0, 1, 0], { uvAt, segments: 0 }), /segments/);
  assert.throws(() => referenceWaterMesh([[0, 0, 0], [4, 0, 0], [1, 0, 1], [4, 0, 4], [0, 0, 4]],
    [0, 1, 0], { uvAt, segments: 4 }), /convex/);
  assert.throws(() => referenceWaterMesh(quad, [0, 1, 0], { uvAt: () => [0, NaN], segments: 1 }), /UV/);
});

test('very narrow faces keep their grid rather than collapsing in the weld', () => {
  const mesh = referenceWaterMesh([[0, 0, 0], [1e6, 0, 0], [1e6, 0, 0.00001], [0, 0, 0.00001]],
    [0, 1, 0], { uvAt, segments: 2 });
  assert.equal(mesh.positions.length / 3, 9);
  assert.equal(mesh.index.length / 3, 8);
});
