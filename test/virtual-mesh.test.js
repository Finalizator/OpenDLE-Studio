import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeVmesh2 } from '../shared/virtual-mesh.js';

test('encodes a UV-mapped VMS2 mesh with little-endian arrays', () => {
  const bytes = encodeVmesh2({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
  });
  const view = new DataView(bytes.buffer);

  assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), 'VMS2');
  assert.deepEqual([view.getUint32(4, true), view.getUint32(8, true), view.getUint32(12, true)], [1, 3, 1]);
  assert.equal(view.getFloat32(16 + 12, true), 1);
  assert.equal(view.getFloat32(16 + 36 * 3 - 4, true), 1);
  assert.deepEqual([view.getUint32(bytes.length - 12, true), view.getUint32(bytes.length - 8, true),
    view.getUint32(bytes.length - 4, true)], [0, 1, 2]);
});

test('rejects malformed or out-of-range mesh data', () => {
  const valid = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
  };
  assert.throws(() => encodeVmesh2({ ...valid, indices: [0, 1, 3] }), /outside the vertex range/);
  assert.throws(() => encodeVmesh2({ ...valid, uvs: [0, 0] }), /UVs must match/);
  assert.throws(() => encodeVmesh2({ ...valid, positions: [0, 0, NaN, 1, 0, 0, 0, 1, 0] }), /positions must be finite/);
});
