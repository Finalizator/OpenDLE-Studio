/**
 * Dynamic lights, using the techniques OpenXRay's renderer uses and this one can afford.
 *
 * X-Ray lights the world with a library of point and spot lights and, for each object, keeps only
 * the ones that can reach it. Its practical machinery is small and worth copying exactly:
 *
 * - **Attenuation** is `max(0, 1/(a0 + a1·d + a2·d²) − d·falloff)`, with `falloff` chosen so the
 *   light reaches exactly zero at its own range. No lookup texture is needed, and a light never
 *   bleeds past the radius the author drew.
 * - **Importance** decides which few lights are shaded. `prepare_lights` in `LightTrack.cpp` sorts
 *   a per-object list by energy and keeps the important ones; here the observer is the camera and
 *   the score is brightness × the screen area the light's sphere can cover.
 * - **Fading** is temporal, not geometric: `LightTrack.cpp` moves a `test` value by `lt_inc` or
 *   `lt_dec` per second, clamps it, and smooths `energy = 0.9·energy + 0.1·test`. A light that
 *   climbs into or falls out of the list therefore fades instead of popping.
 * - **Spot lights** narrow to a cone, and the cone is a smooth edge rather than a hard cut. The
 *   cosine is taken between the lamp's own axis and the direction *to* the shaded point, so the
 *   cone is in front of the lamp; `lightIllumination` below is the same rule the shader evaluates,
 *   for things drawn on the CPU (picture cards), so a lamp cannot light a wall by one rule and a
 *   sprite by another.
 *
 * - **Shadows** are a depth map per shadowed spot light, drawn from the lamp's point of view, plus
 *   the compare X-Ray makes: a fragment behind the nearest recorded surface gets no light. This
 *   engine draws that pass itself (`render.js`), because its world is drawn by node materials that
 *   three's own shadow pipeline does not reach. The pass draws only the level's static geometry, is
 *   skipped entirely for a lamp that has not moved, and the budget is `MAX_SHADOWED_LIGHTS` maps.
 *
 * What is *not* copied is X-Ray's deferred accumulation: it shades light volumes into an `accum`
 * target, so its cost is per covered pixel. This engine's world is a forward pass over a small,
 * fixed number of lights, so the saving here comes from selecting those few lights well rather
 * than from a different pass structure. `MAX_DRAWN_LIGHTS` is that fixed count. Point lights cast no
 * shadows: a point light in X-Ray uses six cube-map faces, and none of the maps here is a cube.
 *
 * Nothing here imports three.js: the renderer, the editor and the tests share these numbers.
 */

/** Lights the world shader can be given at once. X-Ray's own scene budget is similar. */
export const MAX_DRAWN_LIGHTS = 16;
/** Authored lights a project may hold; only the most important ones are drawn. */
export const MAX_AUTHORED_LIGHTS = 64;
/** How many shadow-casting lights are worth their maps. */
export const MAX_SHADOWED_LIGHTS = 2;

/** X-Ray's rise and decay rates for a light's temporal visibility (`lt_inc`/`lt_dec`). */
export const LIGHT_FADE = Object.freeze({ rise: 4, decay: 2, smooth: .1, min: -.5, max: 1 });

export const LIGHT_DEFAULTS = Object.freeze({
  color: '#ffbd72',
  intensity: 1,
  radius: 192,
  /** Degrees: 180 is a point light, anything narrower is a spot. */
  cone: 180,
  /** X-Ray's `attenuation0..2`: constant, linear and quadratic terms of the falloff. */
  attenuation: Object.freeze({ constant: 1, linear: 0, quadratic: 1 }),
  shadows: false,
});

const RAD = Math.PI / 180;
/**
 * X-Ray works in metres and its attenuation constants are tuned for them, while a Doom map is in
 * map units (64 to the metre, the same conversion the physics uses). Evaluating `1/(1+d²)` with
 * `d` in map units would make a 192-unit lamp invisible beyond a few units, so the distance is
 * converted before the curve is applied and the author keeps working in units.
 */
export const UNITS_PER_METRE = 64;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** A light record with its defaults filled in, whatever the author stored. */
export function lightSettings(light = {}) {
  const attenuation = light.attenuation && typeof light.attenuation === 'object' ? light.attenuation : {};
  const pick = (value, fallback, low, high) => (Number.isFinite(Number(value)) ? clamp(Number(value), low, high) : fallback);
  const constant = Math.max(.0001, pick(attenuation.constant, LIGHT_DEFAULTS.attenuation.constant, 0, 1000));
  return {
    color: /^#[0-9a-f]{6}$/i.test(String(light.color ?? '')) ? String(light.color).toLowerCase() : LIGHT_DEFAULTS.color,
    intensity: pick(light.intensity, LIGHT_DEFAULTS.intensity, 0, 10),
    radius: Math.max(1, pick(light.radius, LIGHT_DEFAULTS.radius, 1, 8192)),
    // A cone of 180° is the whole sphere; a narrow one is a spotlight.
    cone: pick(light.cone, LIGHT_DEFAULTS.cone, 1, 180),
    attenuation: {
      constant,
      linear: pick(attenuation.linear, LIGHT_DEFAULTS.attenuation.linear, 0, 1000),
      quadratic: pick(attenuation.quadratic, LIGHT_DEFAULTS.attenuation.quadratic, 0, 1000),
    },
    shadows: Boolean(light.shadows),
  };
}

/**
 * The four numbers the shader evaluates: `1/(a0 + a1·d + a2·d²) − d·falloff`.
 *
 * `falloff` is derived rather than stored so that the light is exactly zero at its radius: with
 * `k = a0 + a1·R + a2·R²`, choosing `falloff = 1/(R·k)` makes the term vanish at `d = R` and
 * leaves `1/a0` at the centre. An author who wants a softer or harder edge changes the three
 * attenuation terms, not a magic fourth number.
 */
export function attenuationCoefficients(settings) {
  const { constant, linear, quadratic } = settings.attenuation;
  const range = Math.max(1e-3, settings.radius);
  const metres = range / UNITS_PER_METRE;
  const atRange = constant + linear * metres + quadratic * metres * metres;
  return { constant, linear, quadratic, falloff: 1 / (metres * atRange) };
}

/**
 * X-Ray's attenuation curve at a distance, without the light's intensity.
 *
 * The shader multiplies the curve by a colour that already carries the intensity, so the curve has
 * to be available on its own; `attenuationAt` is the same number with the intensity folded in, for
 * callers that hold only the settings.
 */
export function attenuationCurve(settings, distance) {
  const { constant, linear, quadratic, falloff } = attenuationCoefficients(settings);
  const d = Math.max(0, Number(distance) || 0) / UNITS_PER_METRE;
  const value = 1 / (constant + linear * d + quadratic * d * d) - d * falloff;
  return Math.max(0, value);
}

/** X-Ray's attenuation at a distance, including the light's intensity. */
export function attenuationAt(settings, distance) {
  return attenuationCurve(settings, distance) * settings.intensity;
}

/**
 * The cone factor for a spot light.
 *
 * `cosAngle` is the cosine between the light's own direction and the direction to the point. The
 * edge is smoothed over the outer half of the cone, so a spotlight has a soft rim instead of the
 * hard circle a `cos > threshold` test would draw.
 */
export function coneFactor(settings, cosAngle) {
  if (settings.cone >= 180) return 1;
  const outer = Math.cos(settings.cone * RAD);
  // The falloff starts a sixth of the way out and runs to the rim: a torch has no visible edge at
  // all, and any hard rim reads as a bug however correct the cone's geometry is.
  const inner = Math.cos(settings.cone * RAD * .15);
  if (outer >= inner) return cosAngle >= outer ? 1 : 0;
  const t = clamp((cosAngle - outer) / (inner - outer), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Where a light shines: the object's own yaw, tilted by its pitch.
 *
 * The tilt is what lets a beam follow a look up and down rather than sweeping a room's full height
 * at eye level. `render.js` aims the sky and the view with `(cos p·cos h, sin p, cos p·sin h)`, and
 * a light uses the same formula, so a lamp tilted with `setEntityTilt` points where the author
 * measured. Positive pitch is up, as it is for the camera.
 */
export function lightDirection(entity = {}) {
  const yaw = (Number(entity.angle) || 0) * RAD;
  const raw = entity.modelTilt?.pitch ?? entity.pitch ?? 0;
  const pitch = clamp(Number(raw) || 0, -90, 90) * RAD;
  // Renderer space: map x stays, map y becomes z, and height becomes y.
  const horizontal = Math.cos(pitch);
  return { x: horizontal * Math.cos(yaw), y: Math.sin(pitch), z: horizontal * Math.sin(yaw) };
}

export function lightPosition(entity = {}, floorHeight = 0) {
  const z = Number.isFinite(entity.z) ? entity.z : floorHeight + (Number(entity.elevation) || 0);
  // A lamp placed by hand hangs 48 units above the height it was put at, which is a ceiling lamp's
  // bulb. A light that a rule carries — a flashlight at the player's eye — says so with
  // `light.height`, and adding 48 to that put the beam a metre above the eyes: the pool then sat
  // far down the room however the player looked, and the beam read as detached from the view.
  const offset = Number.isFinite(entity.light?.height) ? entity.light.height : 48;
  return { x: Number(entity.x) || 0, y: z + offset, z: Number(entity.y) || 0 };
}

/**
 * How much of one light reaches a point, as the RGB a caller adds to a colour.
 *
 * This is the rule the world shader evaluates (`lightAttenuationNode`): the attenuation at the
 * distance, the smooth spot falloff, the light's own colour with its intensity and its temporal
 * fade baked in. A picture drawn on the CPU and a wall drawn by the shader therefore agree.
 *
 * The cone is the part that matters most: without it a narrowed lamp lit every object inside its
 * radius whichever way it pointed, which is what made a flashlight tint the whole screen instead
 * of lighting what it was aimed at.
 */
export function lightIllumination(light, point) {
  const settings = light?.settings;
  if (!settings) return null;
  const position = light.position || { x: 0, y: 0, z: 0 };
  const direction = light.direction || { x: 0, y: 0, z: 1 };
  const dx = (Number(point?.x) || 0) - position.x;
  const dy = (Number(point?.y) || 0) - position.y;
  const dz = (Number(point?.z) || 0) - position.z;
  const distance = Math.hypot(dx, dy, dz);
  const curve = attenuationCurve(settings, distance) * (light.factor ?? 1);
  if (!(curve > 0)) return null;
  // A point sitting on the lamp has no direction to test, so it counts as being in the beam.
  const cosAngle = distance > 1e-6 ? (dx * direction.x + dy * direction.y + dz * direction.z) / distance : 1;
  const spot = coneFactor(settings, cosAngle);
  if (!(spot > 0)) return null;
  const strength = settings.intensity * curve * spot;
  const colour = light.colour || { r: 1, g: 1, b: 1 };
  const scale = curve * spot;
  return { red: colour.r * scale, green: colour.g * scale, blue: colour.b * scale,
    amount: strength, distance };
}

/** Mean colour channel, which is what X-Ray uses to compare lights of different colours. */
export function lightEmittance(settings) {
  const text = settings.color;
  const channels = [1, 3, 5].map(at => parseInt(text.slice(at, at + 2), 16) / 255);
  return (channels[0] + channels[1] + channels[2]) / 3 * settings.intensity;
}

/**
 * The lights worth drawing, in the order they will be shaded.
 *
 * `lights` are `{ id, position, settings }` in renderer space. A light is a candidate when its own
 * sphere can be seen — inside the view frustum, by `isVisible(position, radius)` — and when it is
 * bright enough at the observer to matter; the result is sorted by that importance, so a dim light
 * far away loses to a bright one next to the camera and the fixed shader slots go to the lights
 * that change the picture. This is `CROS_impl::prepare_lights` in X-Ray, with the observer as the
 * camera instead of each object.
 */
export function selectLights(lights, { observer, budget = MAX_DRAWN_LIGHTS, isVisible = null } = {}) {
  const eye = observer || { x: 0, y: 0, z: 0 };
  const ranked = [];
  for (const light of lights) {
    const { settings, position } = light;
    if (!(settings.intensity > 0)) continue;
    const distance = Math.hypot(position.x - eye.x, position.y - eye.y, position.z - eye.z);
    // The frustum decides what is on screen: a lamp behind the camera costs nothing to discard,
    // and one whose sphere reaches into the view is kept even when its centre is outside it.
    if (isVisible && !isVisible(position, settings.radius)) continue;
    // Ranked by how much of the picture the lamp covers, the same trade X-Ray makes when it sorts
    // by energy: brightness times the solid angle its sphere subtends from the observer. Ranking
    // by attenuation at the eye instead would score every lamp outside its own radius — the
    // normal case for a lamp at the far side of a room — as nothing at all.
    const reach = Math.max(settings.radius, distance);
    const importance = lightEmittance(settings) * (settings.radius / reach) * (settings.radius / reach);
    if (!(importance > 1e-6)) continue;
    ranked.push({ ...light, distance, importance });
  }
  ranked.sort((left, right) => right.importance - left.importance);
  return ranked.slice(0, Math.max(0, budget));
}

/**
 * The temporal visibility X-Ray keeps per light, updated for one frame.
 *
 * `target` is 1 for a light that is being drawn and 0 for one that is not; the value moves toward
 * it at the rise or decay rate, is clamped to X-Ray's range, and then eases with its smoothing
 * factor. The result multiplies the light, so a light entering or leaving the selection fades over
 * a fraction of a second instead of flicking on.
 */
export function fadeLight(previous, target, dt) {
  const state = previous && typeof previous === 'object' ? previous : { test: 0, energy: 0 };
  const step = (target > .5 ? LIGHT_FADE.rise : -LIGHT_FADE.decay) * Math.max(0, Number(dt) || 0);
  const test = clamp(state.test + step, LIGHT_FADE.min, LIGHT_FADE.max);
  const energy = state.energy * (1 - LIGHT_FADE.smooth) + test * LIGHT_FADE.smooth;
  return { test, energy };
}

/** The multiplier a light's colour and intensity are scaled by, never below zero. */
export function fadeFactor(state) {
  return Math.max(0, Math.min(1, Number(state?.energy) || 0));
}
