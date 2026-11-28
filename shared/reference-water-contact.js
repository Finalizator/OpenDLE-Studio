/**
 * Waves raised by whatever touches a water surface.
 *
 * A pool that only answers its own drops ignores the player and everything else moving through it:
 * walking, swimming, a barrel rolling off the rim or a body hitting the surface should all leave a
 * ripple behind. `objects` are the physics objects of the frame in renderer coordinates; the frame
 * is the surface chart the shader shades with, so a drop lands where the object actually touched.
 *
 * `previous` is the contact record returned last time, which is what lets a crossing be told from
 * resting: an object that goes from above the surface to below it gets a splash, and one that stays
 * in the band only leaves a trail at a fixed rate. Returning the records rather than keeping them
 * here leaves the lifetime with the caller and makes the whole rule testable without a GPU.
 */
export function contactWaterDrops({ objects, frame, previous = new Map(), time, intensity = 1,
  band = 8, interval = 0.12, radius = 0.03, margin = 0.02 } = {}) {
  if (!Array.isArray(objects)) throw new TypeError('Water contacts need an array of objects');
  if (!(previous instanceof Map)) throw new TypeError('Water contact history must be a Map');
  if (!Number.isFinite(time) || time < 0) throw new RangeError('Water contacts need a non-negative time');
  if (![intensity, band, interval, radius, margin].every(value => Number.isFinite(value)) ||
      intensity < 0 || band <= 0 || interval <= 0 || radius <= 0 || margin < 0) {
    throw new RangeError('Invalid water contact settings');
  }
  const frame_ = frame;
  if (!frame_ || !['center', 'tangentU', 'normal', 'tangentV'].every(key =>
    Array.isArray(frame_[key]) && frame_[key].length === 3 && frame_[key].every(Number.isFinite)) ||
    !Array.isArray(frame_.extent) || frame_.extent.length !== 2 ||
    frame_.extent.some(value => !Number.isFinite(value) || value <= 0)) {
    throw new RangeError('Water contacts need a surface frame');
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const drops = [], contacts = new Map();
  if (intensity <= 0) return { drops, contacts };
  for (const object of objects) {
    if (!object || !Array.isArray(object.position) || object.position.length !== 3 ||
        !object.position.every(Number.isFinite)) throw new TypeError('Water contact object needs a finite position');
    const velocity = Array.isArray(object.velocity) && object.velocity.length === 3 &&
      object.velocity.every(Number.isFinite) ? object.velocity : [0, 0, 0];
    const delta = [object.position[0] - frame_.center[0], object.position[1] - frame_.center[1],
      object.position[2] - frame_.center[2]];
    const u = dot(delta, frame_.tangentU) / frame_.extent[0] + 0.5;
    const v = dot(delta, frame_.tangentV) / frame_.extent[1] + 0.5;
    const height = dot(delta, frame_.normal);
    if (u < -margin || u > 1 + margin || v < -margin || v > 1 + margin || Math.abs(height) > band) continue;
    const key = String(object.id ?? contacts.size);
    const last = previous.get(key);
    const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
    // Going under is a splash, and an object that was exactly at the surface counts as above it:
    // comparing the signs of the two heights missed the frame it rested there before sinking.
    const crossed = Boolean(last) && last.height >= 0 && height < 0;
    const due = !last || time - last.time >= interval;
    contacts.set(key, { time: crossed || due ? time : last.time, height });
    if (!crossed && !due) continue;
    const power = Math.min(0.05, 0.012 + Math.min(speed, 8) * 0.004) * (crossed ? 2 : 1) * intensity;
    drops.push({ id: object.id ?? key, u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)),
      radius, strength: Math.min(0.07, power) });
  }
  return { drops, contacts };
}

/**
 * The things that can disturb a surface this frame: the player and every body the physics world
 * moves, in renderer coordinates (the map's Y is the renderer's Z).
 *
 * A body's translation is in the physics world's own units — map units divided by the physics
 * scale — while the renderer and the surface frame are in map units, so the *entity* supplies the
 * position. Putting the body's translation straight into the frame put every prop's ripple a factor
 * of 64 away from where it really touched the water.
 */
export function contactObjects(state, { physicsScale = 64 } = {}) {
  const objects = [];
  const player = state?.player;
  if (player && Number.isFinite(player.x) && Number.isFinite(player.y)) {
    const velocity = state.momentum || {};
    objects.push({ id: 'player', position: [player.x, player.z ?? 0, player.y],
      velocity: [velocity.x || 0, velocity.z || 0, velocity.y || 0] });
  }
  const bodies = state?.physics?.bodies;
  if (!(bodies instanceof Map)) return objects;
  const entities = new Map((state.entities || []).map(entity => [entity.id, entity]));
  const playerId = (state.entities || []).find(entity => entity.type === 'player')?.id;
  const scale = Number.isFinite(physicsScale) && physicsScale > 0 ? physicsScale : 64;
  for (const [id, body] of bodies) {
    if (id === playerId || typeof body?.isDynamic !== 'function') continue;
    if (!body.isDynamic() && !body.isKinematic()) continue;
    const entity = entities.get(id);
    if (!entity || !Number.isFinite(entity.x) || !Number.isFinite(entity.y)) continue;
    const velocity = body.linvel?.() || { x: 0, y: 0, z: 0 };
    objects.push({ id, position: [entity.x, entity.z ?? 0, entity.y],
      velocity: [velocity.x * scale, velocity.z * scale, velocity.y * scale] });
  }
  return objects;
}
