/*
 * Water simulation algorithms adapted from Clearwater and ThreeJS-water.
 * Copyright (c) 2026 Lumaris; copyright (c) 2021 Martin Renou.
 * See Docs/licenses/clearwater.txt and Docs/licenses/threejs-water.txt.
 */

const TAU = Math.PI * 2;
export const CLEARWATER_SIZE = 256;
export const CLEARWATER_PATCH = 4.6;
export const CLEARWATER_SLOPE = 0.078;

function randomGenerator(seed) {
  let state = seed;
  return () => {
    state |= 0;
    state = state + 0x6D2B79F5 | 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * Clearwater's seeded ocean spectrum. Each texel contains h0(k), conjugate h0(-k).
 * The reference's FFT is unnormalised; its spectrum is already scaled to the target slope.
 */
export function clearwaterSpectrum(size = CLEARWATER_SIZE, patch = CLEARWATER_PATCH) {
  if (!Number.isInteger(size) || size < 2 || (size & (size - 1)) !== 0 || !Number.isFinite(patch) || patch <= 0) {
    throw new RangeError('The spectrum needs a power-of-two size and positive patch length');
  }
  const random = randomGenerator(7);
  const gaussian = () => {
    let u = 0, v = 0;
    while (!u) u = random();
    while (!v) v = random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  };
  const real = new Float32Array(size * size), imaginary = new Float32Array(size * size);
  const kp = TAU / 0.62, cutoff = TAU / 0.045;
  let slopeSquared = 0;
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const kx = TAU * (x < size / 2 ? x : x - size) / patch;
    const kz = TAU * (z < size / 2 ? z : z - size) / patch;
    const k = Math.hypot(kx, kz);
    let power = 0;
    if (k > 1e-6) {
      const logK = Math.log(k / kp);
      const bump = Math.exp(-0.5 * (logK / 0.36) ** 2);
      const tail = 0.035 * Math.exp(-((kp / k) ** 2)) * Math.exp(-((k / cutoff) ** 2));
      const swell = 0.35 * Math.exp(-0.5 * (Math.log(k / (TAU / 1.6)) / 0.3) ** 2);
      const direction = (kx * 0.8 + kz * 0.6) / k;
      const spread = (0.3 + 0.7 * direction * direction) * (direction < 0 ? 0.35 : 1);
      power = (bump + tail + swell) * spread / (k * k * k * k);
    }
    const amplitude = Math.sqrt(power / 2);
    const i = z * size + x;
    real[i] = gaussian() * amplitude;
    imaginary[i] = gaussian() * amplitude;
    slopeSquared += 2 * k * k * (real[i] * real[i] + imaginary[i] * imaginary[i]);
  }
  if (!(slopeSquared > 0)) throw new Error('The ocean spectrum has zero slope');
  const scale = CLEARWATER_SLOPE / Math.sqrt(slopeSquared);
  const spectrum = new Float32Array(size * size * 4);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const i = z * size + x, opposite = ((size - z) % size) * size + (size - x) % size;
    spectrum[i * 4] = real[i] * scale;
    spectrum[i * 4 + 1] = imaginary[i] * scale;
    spectrum[i * 4 + 2] = real[opposite] * scale;
    spectrum[i * 4 + 3] = -imaginary[opposite] * scale;
  }
  return spectrum;
}

/** One unnormalised Stockham stage, matching Clearwater's GPU FFT shader. */
export function clearwaterFFTStage(source, destination, size, stride, horizontal) {
  if (!Number.isInteger(size) || size < 2 || (size & (size - 1)) !== 0 ||
      !source || !destination || source === destination || source.length !== size * size * 4 || destination.length !== source.length ||
      !Number.isInteger(stride) || stride < 1 || stride >= size || (stride & (stride - 1)) !== 0) {
    throw new RangeError('Invalid FFT stage buffers or stride');
  }
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const j = horizontal ? x : z, k = j & (stride - 1);
    const i = ((j - (j & (2 * stride - 1))) >> 1) + k;
    const a = (horizontal ? z * size + i : i * size + x) * 4;
    const b = (horizontal ? z * size + i + size / 2 : (i + size / 2) * size + x) * 4;
    const output = (z * size + x) * 4;
    const angle = Math.PI * k / stride, c = Math.cos(angle), s = Math.sin(angle);
    const sign = (j & stride) !== 0 ? -1 : 1;
    for (let channel = 0; channel < 4; channel += 2) {
      const br = source[b + channel], bi = source[b + channel + 1];
      destination[output + channel] = source[a + channel] + sign * (c * br - s * bi);
      destination[output + channel + 1] = source[a + channel + 1] + sign * (c * bi + s * br);
    }
  }
}

/** Clearwater's animated height, x/z slopes and slope variance, in a repeatable RGBA field. */
export class ClearwaterSpectrum {
  constructor({ size = CLEARWATER_SIZE, patch = CLEARWATER_PATCH } = {}) {
    this.size = size;
    this.patch = patch;
    this.spectrum = clearwaterSpectrum(size, patch);
    this.first = new Float32Array(size * size * 4);
    this.second = new Float32Array(this.first.length);
    this.surface = new Float32Array(this.first.length);
  }

  update(time) {
    if (!Number.isFinite(time)) throw new RangeError('Ocean time must be finite');
    const { size, patch, spectrum } = this;
    let source = this.first, destination = this.second;
    for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
      const kx = TAU * (x < size / 2 ? x : x - size) / patch;
      const kz = TAU * (z < size / 2 ? z : z - size) / patch;
      const k = Math.hypot(kx, kz);
      const frequency = Math.floor(Math.sqrt(9.81 * k + 7.4e-5 * k ** 3) / (TAU / 60)) * (TAU / 60);
      const c = Math.cos(frequency * time), s = Math.sin(frequency * time);
      const at = (z * size + x) * 4;
      const re = spectrum[at] * c - spectrum[at + 1] * s + spectrum[at + 2] * c + spectrum[at + 3] * s;
      const im = spectrum[at] * s + spectrum[at + 1] * c - spectrum[at + 2] * s + spectrum[at + 3] * c;
      source[at] = re * (1 - kx);
      source[at + 1] = im * (1 - kx);
      source[at + 2] = -kz * im;
      source[at + 3] = kz * re;
    }
    for (const horizontal of [true, false]) for (let stride = 1; stride < size; stride *= 2) {
      clearwaterFFTStage(source, destination, size, stride, horizontal);
      [source, destination] = [destination, source];
    }
    for (let at = 0; at < source.length; at += 4) {
      const dx = source[at + 1], dz = source[at + 2];
      this.surface[at] = source[at];
      this.surface[at + 1] = dx;
      this.surface[at + 2] = dz;
      this.surface[at + 3] = dx * dx + dz * dz;
    }
    return this.surface;
  }
}

/** ThreeJS-water's height/velocity field and its normal-update pass. */
export class StillWaterSimulation {
  constructor(size = 256) {
    if (!Number.isInteger(size) || size < 2) throw new RangeError('Ripple grid size must be at least two');
    this.size = size;
    this.field = new Float32Array(size * size * 4);
    this.next = new Float32Array(this.field.length);
  }

  drop(x, y, radius, strength) {
    if (![x, y, radius, strength].every(Number.isFinite) || radius <= 0) throw new RangeError('Invalid ripple drop');
    const { size, field } = this;
    for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
      const distance = Math.hypot(x * 0.5 + 0.5 - (col + 0.5) / size, y * 0.5 + 0.5 - (row + 0.5) / size);
      const drop = Math.max(0, 1 - distance / radius);
      field[(row * size + col) * 4] += (0.5 - Math.cos(drop * Math.PI) * 0.5) * strength;
    }
  }

  step() {
    const { size, field, next } = this;
    const heightAt = (x, y) => field[(Math.max(0, Math.min(size - 1, y)) * size + Math.max(0, Math.min(size - 1, x))) * 4];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 4;
      const average = (heightAt(x - 1, y) + heightAt(x + 1, y) + heightAt(x, y - 1) + heightAt(x, y + 1)) * 0.25;
      const velocity = (field[at + 1] + (average - field[at]) * 2) * 0.995;
      next[at] = field[at] + velocity;
      next[at + 1] = velocity;
    }
    const delta = 1 / size;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 4;
      const dx = next[(y * size + Math.min(size - 1, x + 1)) * 4] - next[at];
      const dz = next[(Math.min(size - 1, y + 1) * size + x) * 4] - next[at];
      const length = Math.hypot(dx, delta, dz);
      next[at + 2] = -dx / length;
      next[at + 3] = -dz / length;
    }
    this.field = next;
    this.next = field;
    return this.field;
  }
}

function smoothstep(low, high, value) {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

function sampleClamped(field, size, u, v, channel) {
  const x = u * size - 0.5, y = v * size - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const read = (col, row) => field[(Math.max(0, Math.min(size - 1, row)) * size +
    Math.max(0, Math.min(size - 1, col))) * 4 + channel];
  const a = read(x0, y0) * (1 - fx) + read(x0 + 1, y0) * fx;
  const b = read(x0, y0 + 1) * (1 - fx) + read(x0 + 1, y0 + 1) * fx;
  return a * (1 - fy) + b * fy;
}

/** Clearwater's local ripple field and normal/curvature pass. */
export class ClearwaterRipples {
  constructor({ size = 256, extent = 7 } = {}) {
    if (!Number.isInteger(size) || size < 2 || !Number.isFinite(extent) || extent <= 0) {
      throw new RangeError('Ripples need a grid of at least two cells and positive extent');
    }
    this.size = size;
    this.extent = extent;
    this.field = new Float32Array(size * size * 4);
    this.next = new Float32Array(this.field.length);
    this.surface = new Float32Array(this.field.length);
  }

  step({ shift = [0, 0], drop = null } = {}) {
    if (!Array.isArray(shift) || shift.length !== 2 || !shift.every(Number.isFinite) ||
        (drop !== null && (!Array.isArray(drop) || drop.length !== 4 || !drop.every(Number.isFinite) || drop[2] <= 0))) {
      throw new RangeError('Invalid ripple shift or drop');
    }
    const { size, extent, field, next, surface } = this;
    const pixel = 1 / size;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * pixel, v = (y + 0.5) * pixel;
      const su = u + shift[0], sv = v + shift[1];
      const height = sampleClamped(field, size, su, sv, 0);
      const average = (sampleClamped(field, size, su + pixel, sv, 0) +
        sampleClamped(field, size, su - pixel, sv, 0) +
        sampleClamped(field, size, su, sv + pixel, 0) +
        sampleClamped(field, size, su, sv - pixel, 0)) * 0.25;
      let velocity = (sampleClamped(field, size, su, sv, 1) + (average - height) * 0.9) * 0.9955;
      let nextHeight = (height + velocity) * 0.9985;
      if (drop && drop[3] !== 0) {
        const distance = Math.hypot(u - drop[0], v - drop[1]);
        if (distance < drop[2]) nextHeight -= drop[3] * (0.5 + 0.5 * Math.cos(3.14159 * distance / drop[2]));
      }
      const edge = smoothstep(0, 0.06, Math.min(u, 1 - u, v, 1 - v));
      const attenuation = 0.9 + 0.1 * edge;
      nextHeight *= attenuation;
      velocity *= attenuation;
      if (su < 0 || sv < 0 || su > 1 || sv > 1) { nextHeight = 0; velocity = 0; }
      const at = (y * size + x) * 4;
      next[at] = nextHeight;
      next[at + 1] = velocity;
      next[at + 2] = 0;
      next[at + 3] = 1;
    }
    const texel = extent / size;
    const heightAt = (x, y) => next[(Math.max(0, Math.min(size - 1, y)) * size +
      Math.max(0, Math.min(size - 1, x))) * 4];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 4, h = next[at];
      const left = heightAt(x - 1, y), right = heightAt(x + 1, y);
      const down = heightAt(x, y - 1), up = heightAt(x, y + 1);
      surface[at] = h;
      surface[at + 1] = (right - left) / (2 * texel);
      surface[at + 2] = (up - down) / (2 * texel);
      surface[at + 3] = (left + right + down + up - 4 * h) / (texel * texel);
    }
    this.field = next;
    this.next = field;
    return surface;
  }
}
