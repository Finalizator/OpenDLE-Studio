import test from 'node:test';
import assert from 'node:assert/strict';
import { bbmodelToGltf, BBMODEL_UNITS_PER_METRE } from '../shared/bbmodel.js';

const UNIT = BBMODEL_UNITS_PER_METRE;

function cube(uuid) {
  const faces = {};
  for (const face of ['east', 'west', 'up', 'down', 'south', 'north']) faces[face] = { uv: [0, 0, 16, 16], texture: 0 };
  return { uuid, name: uuid, type: 'cube', from: [0, 0, 0], to: [16, 16, 16], origin: [0, 0, 0], faces, box_uv: false };
}

function modelWith(keyframes) {
  return {
    meta: { format_version: '5.0', model_format: 'free', box_uv: false },
    name: 'Curves', resolution: { width: 16, height: 16 },
    elements: [cube('cube-a')], groups: [], outliner: ['cube-a'], textures: [], animations: [{
      name: 'curve', length: 1, snapping: 20, loop: 'once',
      animators: { 'cube-a': { type: 'bone', keyframes } },
    }],
  };
}

function accessorValues(json, binary, index) {
  const accessor = json.accessors[index], view = json.bufferViews[accessor.bufferView];
  const stride = view.byteStride || 4 * (accessor.type === 'SCALAR' ? 1 : accessor.type === 'VEC3' ? 3 : 4);
  const start = (view.byteOffset || 0) + (accessor.byteOffset || 0);
  const width = accessor.type === 'SCALAR' ? 1 : accessor.type === 'VEC3' ? 3 : 4;
  const out = [];
  for (let index = 0; index < accessor.count; index++) {
    for (let part = 0; part < width; part++) out.push(new Float32Array(binary.buffer, binary.byteOffset + start + index * stride + part * 4, 1)[0]);
  }
  return out;
}

function bakedZ(keyframes) {
  const { json, binary } = bbmodelToGltf(modelWith(keyframes));
  const clip = json.animations[0];
  const channel = clip.channels.find(entry => entry.target.path === 'translation');
  return accessorValues(json, binary, clip.samplers[channel.sampler].output);
}

const zAt = (values, time) => values[Math.round(time * 20) * 3 + 2];

test('Blockbench Catmull-Rom keys are baked as the curve, not as straight lines between keys', () => {
  const values = bakedZ([
    { channel: 'position', time: 0, interpolation: 'catmullrom', data_points: [{ x: '0', y: '0', z: '0' }] },
    { channel: 'position', time: 0.5, interpolation: 'catmullrom', data_points: [{ x: '0', y: '0', z: '16' }] },
    { channel: 'position', time: 1, interpolation: 'catmullrom', data_points: [{ x: '0', y: '0', z: '0' }] },
  ]);
  // Uniform Catmull-Rom over (0, 0, 16, 0): the segment leaves 0 already heading for the key, so
  // the quarter point is 5 units where a straight line would be at 8. The falling segment has no
  // key after it and duplicates the last one as its tangent, which is why the three-quarter point
  // is 9 rather than 5.
  assert.ok(Math.abs(zAt(values, 0.25) - 5 / UNIT) < 1e-5, `quarter point ${zAt(values, 0.25)}`);
  assert.ok(Math.abs(zAt(values, 0.75) - 9 / UNIT) < 1e-5, `three-quarter point ${zAt(values, 0.75)}`);
  assert.ok(Math.abs(zAt(values, 0.5) - 16 / UNIT) < 1e-5, 'the key itself is still hit exactly');
});

test('Blockbench Bezier handles bend the value between keys and are ignored when absent', () => {
  const straight = bakedZ([
    { channel: 'position', time: 0, interpolation: 'bezier', data_points: [{ x: '0', y: '0', z: '0' }] },
    { channel: 'position', time: 1, interpolation: 'bezier', data_points: [{ x: '0', y: '0', z: '16' }] },
  ]);
  assert.ok(Math.abs(zAt(straight, 0.5) - 8 / UNIT) < 1e-5, 'no handles is a straight line');
  const early = bakedZ([
    { channel: 'position', time: 0, interpolation: 'bezier', data_points: [{ x: '0', y: '0', z: '0' }],
      bezier_right_time: [0, 0, 0.5], bezier_right_value: [0, 0, 16] },
    { channel: 'position', time: 1, interpolation: 'bezier', data_points: [{ x: '0', y: '0', z: '16' }],
      bezier_left_time: [0, 0, -0.5], bezier_left_value: [0, 0, 0] },
  ]);
  assert.ok(zAt(early, 0.5) > 8 / UNIT + 1e-4, `a raised value handle arrives early: ${zAt(early, 0.5)}`);
  const late = bakedZ([
    { channel: 'position', time: 0, interpolation: 'bezier', data_points: [{ x: '0', y: '0', z: '0' }],
      bezier_right_time: [0, 0, 0.8], bezier_right_value: [0, 0, 0] },
    { channel: 'position', time: 1, interpolation: 'bezier', data_points: [{ x: '0', y: '0', z: '16' }],
      bezier_left_time: [0, 0, 0], bezier_left_value: [0, 0, 0] },
  ]);
  assert.ok(zAt(late, 0.5) < 8 / UNIT - 1e-4, `a late time handle lags: ${zAt(late, 0.5)}`);
});
