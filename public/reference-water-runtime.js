/*
 * Frame scheduling adapted from Clearwater and ThreeJS-water.
 * See Docs/licenses/clearwater.txt and Docs/licenses/threejs-water.txt.
 */
import { createClearwaterCausticsGPU, createClearwaterGPU, createReferenceRippleGPU } from './reference-water-gpu.js';
import { createStillWaterCausticsGPU } from './still-water-caustics.js';

function pair(value, label) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) {
    throw new TypeError(`${label} must contain two finite numbers`);
  }
}

/**
 * One water surface's reference simulation and caustics, advanced once per
 * rendered frame. Clearwater positions are in metres; StillWater drops use the
 * reference pool's [-1, 1] coordinates.
 */
export function createReferenceWaterRuntime(renderer, {
  kind, size = 256, extent = 7, causticSize = 1024, causticGrid = kind === 'still' ? 200 : 256,
  initialDrops = true, random = Math.random,
} = {}) {
  if (!['still', 'clearwater'].includes(kind)) throw new Error(`Unknown reference water kind: ${kind}`);
  if (!Number.isInteger(size) || size < 2 || !Number.isFinite(extent) || extent <= 0 ||
      !Number.isInteger(causticSize) || causticSize < 2 || !Number.isInteger(causticGrid) || causticGrid < 1 ||
      typeof initialDrops !== 'boolean' || typeof random !== 'function') throw new RangeError('Invalid reference water settings');
  const resources = [];
  let ripple, spectrum, caustics;
  try {
    ripple = createReferenceRippleGPU(renderer, { kind, size, extent });
    resources.push(ripple);
    if (kind === 'clearwater') {
      spectrum = createClearwaterGPU(renderer, { size });
      resources.push(spectrum);
      caustics = createClearwaterCausticsGPU(renderer, spectrum.texture, { size: causticSize, grid: causticGrid });
    } else {
      caustics = createStillWaterCausticsGPU(renderer, ripple.texture, { size: causticSize, grid: causticGrid });
    }
    resources.push(caustics);
    if (kind === 'still') {
      if (initialDrops) for (let index = 0; index < 20; index++) {
        const x = random(), y = random();
        if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value < 1)) {
          throw new RangeError('Random source must return values in [0, 1)');
        }
        ripple.addDrop(x * 2 - 1, y * 2 - 1, 0.03, index & 1 ? 0.02 : -0.02);
      }
    }
  } catch (error) {
    for (const resource of resources.reverse()) resource.dispose();
    throw error;
  }
  const center = [0, 0], drops = [];
  let active = 0, disposed = false;
  function live() {
    if (disposed) throw new Error('The reference water runtime has been disposed');
  }
  return {
    kind, size, ripple: ripple.texture, spectrum: spectrum?.texture || null, caustics: caustics.texture,
    rippleTarget: ripple.target, spectrumTarget: spectrum?.target || null, causticsTarget: caustics.target,
    get rippleCenter() { return [...center]; },
    get causticShift() { return caustics.shift ? caustics.shift.value.toArray() : [0, 0]; },
    addDrop(x, z, radius = kind === 'still' ? 0.03 : 0.022, strength = kind === 'still' ? 0.04 : 0.07) {
      live();
      if (![x, z, radius, strength].every(Number.isFinite) || radius <= 0) throw new RangeError('Invalid water drop');
      if (kind === 'still') {
        if (x < -1 || x > 1 || z < -1 || z > 1) throw new RangeError('StillWater drop is outside the pool');
        ripple.addDrop(x, z, radius, strength);
      } else {
        const u = (x - center[0]) / extent + 0.5, v = (z - center[1]) / extent + 0.5;
        if (u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95) throw new RangeError('Clearwater drop is outside the ripple window');
        drops.push([u, v, radius, strength]);
        active = 0;
      }
    },
    update(seconds, sun, desiredCenter = center) {
      live();
      if (!Number.isFinite(seconds)) throw new RangeError('Water time must be finite');
      pair(desiredCenter, 'Ripple center');
      if (!Array.isArray(sun) || sun.length !== 3 || !sun.every(Number.isFinite) ||
          Math.abs(Math.hypot(...sun) - 1) > 1e-4 || sun[1] <= 0) {
        throw new RangeError('Water sun direction must be normalized and above the horizon');
      }
      if (kind === 'still') ripple.step();
      else {
        spectrum.update(seconds * 0.9);
        const texel = extent / size;
        const shift = desiredCenter.map((value, axis) => Math.round((value - center[axis]) / texel));
        if (active < 900) {
          ripple.step({ offset: shift.map(value => value / size), disturbance: drops.shift() || null });
          active++;
        }
        center[0] += shift[0] * texel;
        center[1] += shift[1] * texel;
      }
      caustics.update(sun);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const resource of resources.reverse()) resource.dispose();
    },
  };
}
