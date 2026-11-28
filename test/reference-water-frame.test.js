import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceWaterFrame } from '../shared/reference-water-frame.js';

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

test('horizontal brush frame covers the face in reference pool coordinates', () => {
  const frame = referenceWaterFrame([[10, 4, 20], [30, 4, 20], [30, 4, 60], [10, 4, 60]], [0, 2, 0]);
  assert.deepEqual(frame.center, [20, 4, 40]);
  assert.deepEqual(frame.extent, [20, 40]);
  assert.deepEqual(frame.tangentU, [1, 0, 0]);
  assert.deepEqual(frame.tangentV, [0, 0, 1]);
});

test('vertical and sloped faces get an orthonormal frame', () => {
  for (const [points, normal] of [
    [[[3, 0, 0], [3, 4, 0], [3, 4, 6], [3, 0, 6]], [1, 0, 0]],
    [[[0, 0, 0], [2, 2, 0], [2, 2, 4], [0, 0, 4]], [-1, 1, 0]],
  ]) {
    const frame = referenceWaterFrame(points, normal);
    for (const axis of [frame.normal, frame.tangentU, frame.tangentV]) assert.ok(Math.abs(dot(axis, axis) - 1) < 1e-12);
    assert.ok(Math.abs(dot(frame.tangentU, frame.normal)) < 1e-12);
    assert.ok(Math.abs(dot(frame.tangentV, frame.normal)) < 1e-12);
    assert.ok(frame.extent.every(size => size > 0));
    for (const point of points) {
      const offset = point.map((value, i) => value - frame.center[i]);
      assert.ok(Math.abs(dot(offset, frame.tangentU)) <= frame.extent[0] / 2 + 1e-12);
      assert.ok(Math.abs(dot(offset, frame.tangentV)) <= frame.extent[1] / 2 + 1e-12);
    }
  }
});

test('rejects degenerate and nonplanar input', () => {
  assert.throws(() => referenceWaterFrame([[0, 0, 0], [1, 0, 0], [2, 0, 0]], [0, 1, 0]), RangeError);
  assert.throws(() => referenceWaterFrame([[0, 0, 0], [1, 0, 1], [2, 0, 2]], [0, 1, 0]), RangeError);
  assert.throws(() => referenceWaterFrame([[0, 0, 0], [1, 0, 0], [1, 1, 1]], [0, 1, 0]), RangeError);
  assert.throws(() => referenceWaterFrame([[0, 0, 0], [1, 0, 0], [0, 0, 1]], [0, 0, 0]), RangeError);
});
