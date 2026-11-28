import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLEARWATER_PATCH, CLEARWATER_SIZE, CLEARWATER_SLOPE, ClearwaterRipples, ClearwaterSpectrum,
  StillWaterSimulation, clearwaterFFTStage, clearwaterSpectrum,
} from '../shared/reference-water-simulation.js';

const close = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected} (tolerance ${tolerance})`);

test('Clearwater spectrum uses the reference dimensions, seed, conjugates and target slope', () => {
  const data = clearwaterSpectrum();
  assert.equal(data.length, CLEARWATER_SIZE ** 2 * 4);
  assert.deepEqual(data, clearwaterSpectrum(), 'the reference seed produces the same field');
  let slopeSquared = 0;
  for (let z = 0; z < CLEARWATER_SIZE; z++) for (let x = 0; x < CLEARWATER_SIZE; x++) {
    const at = (z * CLEARWATER_SIZE + x) * 4;
    const opposite = (((CLEARWATER_SIZE - z) % CLEARWATER_SIZE) * CLEARWATER_SIZE +
      (CLEARWATER_SIZE - x) % CLEARWATER_SIZE) * 4;
    close(data[at + 2], data[opposite]);
    close(data[at + 3], -data[opposite + 1]);
    const kx = Math.PI * 2 * (x < CLEARWATER_SIZE / 2 ? x : x - CLEARWATER_SIZE) / CLEARWATER_PATCH;
    const kz = Math.PI * 2 * (z < CLEARWATER_SIZE / 2 ? z : z - CLEARWATER_SIZE) / CLEARWATER_PATCH;
    slopeSquared += 2 * (kx * kx + kz * kz) * (data[at] ** 2 + data[at + 1] ** 2);
  }
  close(Math.sqrt(slopeSquared), CLEARWATER_SLOPE, 1e-7);
});

test('Stockham passes reproduce a two-dimensional inverse DFT without normalization', () => {
  const size = 8;
  let source = new Float32Array(size * size * 4), destination = new Float32Array(source.length);
  source[(2 * size + 1) * 4] = 0.75;
  source[(5 * size + 3) * 4 + 1] = -0.25;
  for (const horizontal of [true, false]) for (let stride = 1; stride < size; stride *= 2) {
    clearwaterFFTStage(source, destination, size, stride, horizontal);
    [source, destination] = [destination, source];
  }
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const a = 2 * Math.PI * (x + 2 * z) / size;
    const b = 2 * Math.PI * (3 * x + 5 * z) / size;
    const at = (z * size + x) * 4;
    close(source[at], 0.75 * Math.cos(a) + 0.25 * Math.sin(b));
    close(source[at + 1], 0.75 * Math.sin(a) - 0.25 * Math.cos(b));
  }
});

test('Clearwater resolves slope moments and loops after 60 seconds', () => {
  const simulation = new ClearwaterSpectrum({ size: 32 });
  const before = simulation.update(5).slice();
  const after = simulation.update(65);
  let variation = 0;
  for (let at = 0; at < before.length; at += 4) {
    for (let channel = 0; channel < 4; channel++) close(after[at + channel], before[at + channel], 1e-6);
    close(before[at + 3], before[at + 1] ** 2 + before[at + 2] ** 2);
    variation += Math.abs(before[at]);
  }
  assert.ok(variation > 0, 'the field is not flat');
});

test('StillWater drop and update reproduce the height, velocity and normal equations', () => {
  const size = 8, simulation = new StillWaterSimulation(size);
  simulation.drop(0, 0, 0.3, 0.04);
  const previous = simulation.field.slice();
  const result = simulation.step();
  const height = (x, y) => previous[(Math.max(0, Math.min(size - 1, y)) * size +
    Math.max(0, Math.min(size - 1, x))) * 4];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (y * size + x) * 4;
    const average = (height(x - 1, y) + height(x + 1, y) + height(x, y - 1) + height(x, y + 1)) / 4;
    const velocity = (average - height(x, y)) * 2 * 0.995;
    close(result[at], height(x, y) + velocity);
    close(result[at + 1], velocity);
    const dx = result[(y * size + Math.min(size - 1, x + 1)) * 4] - result[at];
    const dz = result[(Math.min(size - 1, y + 1) * size + x) * 4] - result[at];
    const length = Math.hypot(dx, 1 / size, dz);
    close(result[at + 2], -dx / length);
    close(result[at + 3], -dz / length);
  }
  assert.notDeepEqual(result, previous);
});

test('Clearwater ripple drop resolves gradients and curvature and advects its field', () => {
  const size = 16, extent = 7;
  const simulation = new ClearwaterRipples({ size, extent });
  const result = simulation.step({ drop: [0.5, 0.5, 0.3, 0.04] }).slice();
  const h = (x, y) => result[(Math.max(0, Math.min(size - 1, y)) * size +
    Math.max(0, Math.min(size - 1, x))) * 4];
  const texel = extent / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (y * size + x) * 4;
    close(result[at + 1], (h(x + 1, y) - h(x - 1, y)) / (2 * texel));
    close(result[at + 2], (h(x, y + 1) - h(x, y - 1)) / (2 * texel));
    close(result[at + 3], (h(x + 1, y) + h(x - 1, y) + h(x, y + 1) + h(x, y - 1) - 4 * h(x, y)) / texel ** 2);
  }
  assert.ok(result.some(value => value < 0), 'the drop displaces the water');
  simulation.step({ shift: [1, 0] });
  assert.ok(simulation.field.every((value, index) => index % 4 === 3 ? value === 1 : value === 0),
    'samples moved outside the local field are cleared');
});

test('simulations reject invalid dimensions and non-finite inputs', () => {
  assert.throws(() => clearwaterSpectrum(3), RangeError);
  assert.throws(() => clearwaterSpectrum(16, 0), RangeError);
  assert.throws(() => clearwaterFFTStage(new Float32Array(36), new Float32Array(36), 3, 1, true), RangeError);
  assert.throws(() => new ClearwaterSpectrum({ size: 16 }).update(NaN), RangeError);
  assert.throws(() => new StillWaterSimulation(1), RangeError);
  assert.throws(() => new StillWaterSimulation(16).drop(0, 0, 0, 1), RangeError);
  assert.throws(() => new ClearwaterRipples({ extent: 0 }), RangeError);
  assert.throws(() => new ClearwaterRipples().step({ shift: [NaN, 0] }), RangeError);
});
