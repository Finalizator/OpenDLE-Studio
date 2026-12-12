/**
 * An instance's own clock.
 *
 * The game already runs on a clock the sheet can scale (`setTimeScale`). Construct also lets one
 * object run slower or faster than that: a boss that telegraphs in slow motion while everything
 * else is normal. `state.time` is the world's clock, and an entity with a `timeScale` of its own
 * reads a second one, kept in `state.entityClocks` and advanced by the step that owns the frame.
 *
 * The clock only exists for objects that ask for one. Everything else answers `state.time`, which
 * is both what it always did and one map lookup cheaper than giving every entity a counter.
 */
export const DEFAULT_TIME_SCALE = 1;
export const MAX_TIME_SCALE = 10;

/** The scale an entity runs on, clamped to the range the action accepts. */
export function timeScaleOf(entity) {
  const scale = Number(entity?.timeScale);
  if (!Number.isFinite(scale)) return DEFAULT_TIME_SCALE;
  return Math.min(MAX_TIME_SCALE, Math.max(0, scale));
}

/** Whether this entity's clock is worth keeping: only an object that asked for one has it. */
export const hasOwnClock = entity => timeScaleOf(entity) !== DEFAULT_TIME_SCALE;

/** Seconds as this instance counts them. */
export function entityClock(state, entity) {
  if (!state || !hasOwnClock(entity)) return state?.time ?? 0;
  return state.entityClocks?.get(entity.id) ?? state.time ?? 0;
}

/**
 * Advances every instance clock by one frame of world time, and drops the clocks of objects that
 * went back to the world's own speed so the map does not grow with every scale that was set once.
 */
export function advanceEntityClocks(state, dt) {
  const clocks = state.entityClocks;
  if (!clocks?.size) return;
  for (const entity of state.entities || []) {
    if (!clocks.has(entity.id)) continue;
    if (!hasOwnClock(entity)) { clocks.delete(entity.id); continue; }
    clocks.set(entity.id, (clocks.get(entity.id) ?? state.time - dt) + dt * timeScaleOf(entity));
  }
}
