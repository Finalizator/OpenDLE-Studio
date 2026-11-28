/**
 * The random waves that keep a still pool from becoming a mirror.
 *
 * StillWaterPool's simulation is damped: the twenty drops it starts with are
 * gone after a few seconds and the surface settles into glass. A pool that is
 * moving when it is made and still a moment later is not the reference's look,
 * so the surface keeps receiving small drops for as long as it exists.
 *
 * `intensity` is the shader's own `idleWaves` dial: zero leaves the surface
 * alone, one raises a drop every `interval` seconds. Times and drops are
 * returned rather than applied so the schedule can be tested without a GPU.
 */
export function idleWaterDrops({ elapsed = 0, seconds, intensity = 1, random = Math.random,
  interval = 0.45, limit = 64 } = {}) {
  if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Idle waves need a non-negative elapsed time');
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new RangeError('Idle wave carry-over must be non-negative');
  if (!Number.isFinite(intensity) || intensity < 0) throw new RangeError('Idle wave intensity must be non-negative');
  if (!Number.isFinite(interval) || interval <= 0) throw new RangeError('Idle wave interval must be positive');
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Idle wave limit must be a positive integer');
  if (typeof random !== 'function') throw new TypeError('Idle waves need a random source');
  if (intensity <= 0) return { drops: [], elapsed: 0 };
  const strength = Math.min(1, intensity);
  // A strong dial means more waves, not bigger ones: the reference's own drops are small, and a
  // handful of enormous ones looks like rain rather than a pool.
  const spacing = interval / strength;
  let pending = elapsed + seconds;
  const drops = [];
  while (pending >= spacing && drops.length < limit) {
    pending -= spacing;
    const x = random(), z = random(), size = random(), power = random();
    if (![x, z, size, power].every(value => Number.isFinite(value) && value >= 0 && value < 1)) {
      throw new RangeError('Random source must return values in [0, 1)');
    }
    drops.push({ x: x * 2 - 1, z: z * 2 - 1, radius: 0.018 + size * 0.03,
      strength: (0.008 + power * 0.018) * strength });
  }
  return { drops, elapsed: pending };
}
