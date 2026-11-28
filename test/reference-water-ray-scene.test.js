import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWaterRayScene, traceWaterRay } from '../shared/reference-water-ray-scene.js';

const triangle = (z, material = 0) => ({
  positions: [[0, 0, z], [2, 0, z], [0, 2, z]],
  uvs: [[0, 0], [1, 0], [0, 1]],
  material,
});

test('stackless BVH returns the closest triangle, its original id, material, and interpolated UV', () => {
  const scene = buildWaterRayScene([triangle(8, 3), triangle(2, 7), triangle(5, 9)], { leafSize: 1 });
  const hit = traceWaterRay(scene, [0.5, 0.25, 0], [0, 0, 1]);
  assert.equal(hit.triangle, 1);
  assert.equal(hit.material, 7);
  assert.equal(hit.distance, 2);
  assert.deepEqual(hit.uv, [0.25, 0.125]);
  assert.equal(traceWaterRay(scene, [0.5, 0.25, 0], [0, 0, 1], { near: 3 }).triangle, 2);
  assert.equal(traceWaterRay(scene, [0.5, 0.25, 0], [0, 0, 1], { far: 1 }), null);
});

test('parallel slabs, reverse rays, misses, and empty scenes', () => {
  const scene = buildWaterRayScene([triangle(2)]);
  assert.equal(traceWaterRay(scene, [3, 0, 0], [0, 0, 1]), null);
  assert.equal(traceWaterRay(scene, [0, 0, 0], [1, 0, 0]), null);
  assert.equal(traceWaterRay(scene, [0.5, 0.5, 4], [0, 0, -1]).distance, 2);
  assert.equal(traceWaterRay(buildWaterRayScene([]), [0, 0, 0], [0, 1, 0]), null);
  assert.throws(() => traceWaterRay(scene, [0, 0, 0], [0, 0, 0]), RangeError);
});

test('front and back material sides match the geometric winding', () => {
  const front = buildWaterRayScene([{ ...triangle(2), side: 1 }]);
  const back = buildWaterRayScene([{ ...triangle(2), side: -1 }]);
  assert.equal(traceWaterRay(front, [0.5, 0.5, 0], [0, 0, 1]), null);
  assert.equal(traceWaterRay(front, [0.5, 0.5, 4], [0, 0, -1]).distance, 2);
  assert.equal(traceWaterRay(back, [0.5, 0.5, 4], [0, 0, -1]), null);
  assert.equal(traceWaterRay(back, [0.5, 0.5, 0], [0, 0, 1]).distance, 2);
});

test('alpha-tested candidates can be skipped without hiding geometry behind them', () => {
  const scene = buildWaterRayScene([triangle(2, 1), triangle(3, 2), triangle(4, 3)], { leafSize: 1 });
  const ray = [[0.5, 0.25, 0], [0, 0, 1]];
  const hit = traceWaterRay(scene, ...ray, { acceptHit: candidate => candidate.material !== 1 && candidate.uv[0] === 0.25 });
  assert.equal(hit.material, 2);
  assert.equal(hit.distance, 3);
  assert.equal(traceWaterRay(scene, ...ray, { acceptHit: () => false }), null);
  assert.throws(() => traceWaterRay(scene, ...ray, { acceptHit: 1 }), TypeError);
});

test('interpolates vertex lighting using the hit barycentric coordinates', () => {
  const scene = buildWaterRayScene([{ ...triangle(2), light: [0.2, 0.6, 1] }]);
  const hit = traceWaterRay(scene, [0.5, 0.25, 0], [0, 0, 1]);
  assert.ok(Math.abs(hit.light - (0.2 * 0.625 + 0.6 * 0.25 + 1 * 0.125)) < 1e-7);
  assert.throws(() => buildWaterRayScene([{ ...triangle(2), light: [1, 2] }]), TypeError);
});

test('BVH traversal agrees with independently computed plane intersections', () => {
  const triangles = Array.from({ length: 60 }, (_, i) => ({
    positions: [[i % 5, 0, i + 1], [i % 5 + 2, 0, i + 1], [i % 5, 2, i + 1]],
    uvs: [[0, 0], [1, 0], [0, 1]], material: i,
  }));
  const scene = buildWaterRayScene(triangles, { leafSize: 3 });
  for (let x = -1; x <= 7; x += 0.25) {
    for (let y = -0.5; y <= 2.5; y += 0.25) {
      for (const [z, dz] of [[0, 1], [65, -1]]) {
        const candidates = triangles.map((t, i) => {
          const d = (t.positions[0][2] - z) / dz;
          const u = (x - t.positions[0][0]) / 2, v = y / 2;
          return d > 0 && u >= 0 && v >= 0 && u + v <= 1 ? { i, d } : null;
        }).filter(Boolean).sort((a, b) => a.d - b.d);
        const hit = traceWaterRay(scene, [x, y, z], [0, 0, dz]);
        assert.equal(hit?.triangle ?? null, candidates[0]?.i ?? null);
        if (hit) assert.equal(hit.distance, candidates[0].d);
      }
    }
  }
});

test('rejects invalid triangles and values which cannot be stored in the GPU texture', () => {
  assert.throws(() => buildWaterRayScene([triangle(1)], { leafSize: 0 }), RangeError);
  assert.throws(() => buildWaterRayScene([{ ...triangle(1), material: 16777216 }]), RangeError);
  assert.throws(() => buildWaterRayScene([triangle(1e40)]), RangeError);
  assert.throws(() => buildWaterRayScene([{ ...triangle(1), uvs: [[0, 0]] }]), TypeError);
});
