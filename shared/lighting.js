/**
 * Lighting settings: ambient fill, a sky/ground hemisphere, a directional sun and the
 * approximation of global illumination this renderer can actually afford.
 *
 * The world surfaces are drawn from Doom's per-sector light, which is a flat scalar per vertex:
 * it has no notion of which way a face points, so two walls of a corner are lit identically and
 * a shadowed corner reads exactly like an open one. This module describes the extra terms an
 * author can add on top — sun direction, sky bounce, ambient fill — as plain numbers, so the
 * editor, the play runtime and the tests all agree on what a setting means before any shader
 * sees it.
 *
 * True path-traced global illumination is not something a browser preview does at 60 fps on a
 * whole map. What is offered instead is honest about being an approximation:
 *
 * - `ambient` — a flat fill for surfaces the sector light leaves black,
 * - `sky` — a hemisphere: up-facing surfaces take the sky colour, down-facing ones the ground,
 * - `indirect` — a fraction of each sector's own light added back into the ambient term, which is
 *   what makes a bright room light its own ceiling instead of only its floor,
 * - `sun` — one directional light with a real shadow map for the shadow option,
 * - `brush` — the level a hand-drawn brush surface starts from. A brush belongs to no sector, so
 *   there is no Doom light to multiply it by; `1` draws its texture exactly as bright as it has
 *   always been, and a lower value builds the dark room a lamp or a flashlight can light.
 *
 * Every term defaults to zero, so a project that never touches these settings renders exactly as
 * it did before they existed.
 */

/** Colours are `#rrggbb`; directions are degrees like every other angle in a project. */
export const LIGHTING_MODES = Object.freeze(['none', 'ambient', 'bounce']);

export const LIGHTING_DEFAULTS = Object.freeze({
  // `none` keeps the old behaviour; `ambient` adds the fill and sky terms; `bounce` also feeds
  // each sector's own light back into the ambient term.
  mode: 'none',
  ambient: { color: '#8899aa', intensity: 0 },
  sky: { color: '#a8c8ff', ground: '#3b3f44', intensity: 0 },
  indirect: 0,
  sun: { enabled: false, azimuth: 135, elevation: 40, color: '#fff2d5', intensity: 1, shadows: false },
  exposure: 1,
  // A hand-drawn brush belongs to no sector, so there is no sector light to multiply it by. This
  // is the level its surfaces are drawn at instead: 1 keeps a brush exactly as bright as its
  // texture (what it has always been), and lowering it builds a dark room for a lamp to cut into.
  brush: 1,
});

export const LIGHTING_LIMITS = Object.freeze({
  intensity: [0, 8], indirect: [0, 2], exposure: [.1, 8], brush: [0, 1],
});

const DEG = Math.PI / 180;
const colour = /^#[0-9a-f]{6}$/i;

const clamp = (value, [low, high], fallback = low) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, number));
};
const pickColour = (value, fallback) => colour.test(String(value ?? '')) ? String(value).toLowerCase() : fallback;

/**
 * The settings a project actually has: defaults, then whatever the author stored, clamped.
 *
 * Reading through this means a hand-edited project or an older save cannot produce a negative
 * intensity, an out-of-range exposure or a missing record the renderer then has to guard against.
 */
export function normalizeLighting(value = {}) {
  const source = value && typeof value === 'object' ? value : {};
  const mode = LIGHTING_MODES.includes(source.mode) ? source.mode : LIGHTING_DEFAULTS.mode;
  const sun = { ...LIGHTING_DEFAULTS.sun, ...(source.sun || {}) };
  return {
    mode,
    ambient: {
      color: pickColour(source.ambient?.color, LIGHTING_DEFAULTS.ambient.color),
      intensity: clamp(source.ambient?.intensity, LIGHTING_LIMITS.intensity, 0),
    },
    sky: {
      color: pickColour(source.sky?.color, LIGHTING_DEFAULTS.sky.color),
      ground: pickColour(source.sky?.ground, LIGHTING_DEFAULTS.sky.ground),
      intensity: clamp(source.sky?.intensity, LIGHTING_LIMITS.intensity, 0),
    },
    indirect: clamp(source.indirect, LIGHTING_LIMITS.indirect, 0),
    sun: {
      enabled: Boolean(sun.enabled),
      azimuth: clamp(sun.azimuth, [-360, 360], LIGHTING_DEFAULTS.sun.azimuth),
      elevation: clamp(sun.elevation, [-90, 90], LIGHTING_DEFAULTS.sun.elevation),
      color: pickColour(sun.color, LIGHTING_DEFAULTS.sun.color),
      intensity: clamp(sun.intensity, LIGHTING_LIMITS.intensity, 0),
      shadows: Boolean(sun.shadows),
    },
    exposure: clamp(source.exposure, LIGHTING_LIMITS.exposure, 1),
    brush: clamp(source.brush, LIGHTING_LIMITS.brush, LIGHTING_DEFAULTS.brush),
  };
}

/**
 * The unit vector pointing *towards* the sun, in renderer space.
 *
 * Renderer space is the map rotated: x stays, the map's height axis becomes y (up) and the map's
 * y becomes z. The sky's own disc is drawn from the same formula, so a sun the author placed in
 * the sky and the light that casts the shadows come from the same place instead of two.
 */
export function sunDirection(sun = LIGHTING_DEFAULTS.sun) {
  const elevation = clamp(sun.elevation, [-90, 90], 40) * DEG;
  const azimuth = clamp(sun.azimuth, [-360, 360], 135) * DEG;
  const horizontal = Math.cos(elevation);
  return {
    x: horizontal * Math.cos(azimuth),
    y: Math.sin(elevation),
    z: horizontal * Math.sin(azimuth),
  };
}

/** `#rrggbb` to a 0..1 triple, so the shader maths below is plain numbers. */
export function rgbOf(value) {
  const text = pickColour(value, '#000000');
  return [1, 3, 5].map(at => parseInt(text.slice(at, at + 2), 16) / 255);
}

/**
 * What a surface adds on top of its sector light, in display space.
 *
 * `normal` is the renderer-space normal of the surface, `surfaceLight` the sector's own 0..1
 * brightness. The result is a colour to add after the sector light has been gamma-mapped, which
 * is why an untouched setting (all terms zero) leaves the picture byte-for-byte what it was.
 */
export function surfaceLighting({ normal, surfaceLight = 0, lighting } = {}) {
  const settings = normalizeLighting(lighting);
  if (settings.mode === 'none') return { colour: [0, 0, 0], sun: 0, ambient: 0 };
  const up = Number.isFinite(normal?.y) ? normal.y : 0;
  const hemisphere = up * .5 + .5;
  const [skyR, skyG, skyB] = rgbOf(settings.sky.color);
  const [groundR, groundG, groundB] = rgbOf(settings.sky.ground);
  const [ambientR, ambientG, ambientB] = rgbOf(settings.ambient.color);
  const bounce = settings.mode === 'bounce' ? Math.min(1, Math.max(0, Number(surfaceLight) || 0)) * settings.indirect : 0;
  const amount = settings.ambient.intensity + bounce;
  const sun = settings.sun.enabled
    ? Math.max(0, dot(normal, sunDirection(settings.sun))) * settings.sun.intensity
    : 0;
  const [sunR, sunG, sunB] = rgbOf(settings.sun.color);
  const ambient = [
    skyR * hemisphere * settings.sky.intensity + ambientR * amount,
    skyG * hemisphere * settings.sky.intensity + ambientG * amount,
    skyB * hemisphere * settings.sky.intensity + ambientB * amount,
  ];
  return {
    colour: [
      clamp01(ambient[0] + sunR * sun),
      clamp01(ambient[1] + sunG * sun),
      clamp01(ambient[2] + sunB * sun),
    ],
    sun, ambient: ambient[0] * .2126 + ambient[1] * .7152 + ambient[2] * .0722,
  };
}

/** Dot product that tolerates a missing normal, which reads as pointing straight up. */
function dot(normal, direction) {
  const x = Number.isFinite(normal?.x) ? normal.x : 0;
  const y = Number.isFinite(normal?.y) ? normal.y : 0;
  const z = Number.isFinite(normal?.z) ? normal.z : 0;
  return x * direction.x + y * direction.y + z * direction.z;
}

const clamp01 = value => Math.min(1, Math.max(0, value));

/**
 * A one-line description of the settings, for the panel and for a report from a tool.
 *
 * It names what is actually on, so "global illumination: bounce, 0.35" can never be read as
 * something the renderer is doing differently from what it is.
 */
export function lightingSummary(lighting) {
  const settings = normalizeLighting(lighting);
  const brush = settings.brush === 1 ? '' : `brush lit at ${settings.brush}`;
  if (settings.mode === 'none') return brush ? `Sector light only · ${brush}` : 'Sector light only';
  const parts = [settings.mode === 'bounce' ? 'Global illumination: bounce' : 'Global illumination: ambient'];
  if (brush) parts.push(brush);
  if (settings.ambient.intensity) parts.push(`fill ${settings.ambient.intensity}`);
  if (settings.sky.intensity) parts.push(`sky ${settings.sky.intensity}`);
  if (settings.mode === 'bounce' && settings.indirect) parts.push(`bounce ${settings.indirect}`);
  if (settings.sun.enabled) parts.push(`sun ${settings.sun.azimuth}°/${settings.sun.elevation}° ${settings.sun.intensity}${settings.sun.shadows ? ' + shadows' : ''}`);
  if (settings.exposure !== 1) parts.push(`exposure ${settings.exposure}`);
  return parts.join(' · ');
}
