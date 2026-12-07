/**
 * The player's flashlight, as an engine feature rather than a map object.
 *
 * The first version installed a lamp *thing* into `project.map.entities` and drove it with three
 * event rules. Everything a level change keeps is per level — the map and its things are level
 * data, and so are the event sheets — so the beam stopped existing the moment the player travelled
 * to the next map, which GZDoom's own torch (a renderer feature) does not do. The feature now lives
 * where the engine's other game-wide settings do: `project.flashlight` (see `shared/game-levels.js`
 * `sharedKeys`) says whether the game carries a torch, and the runtime carries it.
 *
 * Nothing here imports three.js, so the renderer, the runtime and the tests share one beam.
 */
import { add, eyePosition, magnitude, normalise, playerBasis, scale, subtract, viewDirection } from './gravity.js';
import { lightSettings } from './dynamic-lights.js';
import { sectorAt } from './sectors.js';
import { INPUT_KEYS } from './engine-script.js';

/** The id the renderer's light slots give the beam. It is not an entity, but it fades like one. */
export const FLASHLIGHT_ID = 'engine_flashlight';
/** What turns the beam on and off until an author picks another key. */
export const FLASHLIGHT_KEY = 'KeyF';
/**
 * Where the lamp sits relative to the eye, in map units: X-Ray's `TORCH_OFFSET` (0.2 m left, 0.1 m
 * up, 0.3 m behind the head, `xrGame/Torch.cpp`) in the same proportions, scaled down so the lamp
 * stays inside the player's 12-unit cylinder. Off the view axis is what makes the beam's shadows
 * visible — a lamp exactly at the camera hides every shadow behind the thing casting it — and
 * behind the eye rather than in front of it is what keeps it on the player's side of a wall they
 * are pressed against: a lamp held 16 units ahead used to end up inside that wall and lose the
 * whole beam to it.
 */
export const FLASHLIGHT_OFFSET = Object.freeze({ left: 6, up: 4, back: 9 });
/**
 * What the beam looks like: a narrow, warm cone that reaches across a Doom room.
 *
 * The numbers are X-Ray's, in map units: attenuation is `1/(a0 + a2·d²)` with d in metres, faded
 * to nothing at the radius. A torch in S.T.A.L.K.E.R. reaches across a whole building, so the range
 * is twenty metres and the quadratic term small: full strength at arm's length, about half at four
 * metres, a fifth at eight, still a visible pool at the end of a Doom corridor. (`a2 = 1` over ten
 * metres, the first version, left 4% of the beam at eight metres — once surfaces were also lit by
 * `N·L`, a torch that lit only the floor at the player's feet.)
 */
export const FLASHLIGHT_PROFILE = Object.freeze({ color: '#fff3d6', intensity: 2.5, radius: 1280, cone: 34,
  attenuation: Object.freeze({ constant: 1, linear: 0, quadratic: .06 }),
  // What stands in front of the beam stops it: the renderer keeps a depth map of the level from the
  // lamp's own point of view and draws no light behind whatever that map records.
  shadows: true });

/** The fields a beam's light record has, and the three attenuation terms it stores. */
const LIGHT_KEYS = ['color', 'intensity', 'radius', 'cone', 'attenuation', 'shadows'];
const ATTENUATION_KEYS = ['constant', 'linear', 'quadratic'];

/** The written hint a project's own sheet shows; kept here so the message and the key agree. */
export const FLASHLIGHT_HINT = `Flashlight: press ${FLASHLIGHT_KEY} to switch the beam on or off.`;

/**
 * The light record the beam uses: the profile, with whatever the project set on top of it.
 *
 * Only the fields a beam has are copied, so a record that came from an older install's lamp thing —
 * which carried `height`, the offset that hangs a placed lamp from the ceiling — loses it here
 * rather than carrying a field the project's validator would refuse.
 */
export function flashlightLight(light = {}) {
  const source = light && typeof light === 'object' ? light : {};
  const pick = key => (source[key] === undefined ? FLASHLIGHT_PROFILE[key] : source[key]);
  const attenuation = source.attenuation && typeof source.attenuation === 'object' ? source.attenuation : {};
  return { color: pick('color'), intensity: pick('intensity'), radius: pick('radius'), cone: pick('cone'),
    shadows: pick('shadows'),
    attenuation: Object.fromEntries(ATTENUATION_KEYS.map(key =>
      [key, attenuation[key] === undefined ? FLASHLIGHT_PROFILE.attenuation[key] : attenuation[key]])) };
}

/** The game-wide flashlight setting, or null when the game carries none. */
export function flashlightConfig(project) {
  const config = project?.flashlight;
  if (!config || config.enabled !== true) return null;
  return { key: INPUT_KEYS.includes(config.key) ? config.key : FLASHLIGHT_KEY, light: flashlightLight(config.light) };
}

/**
 * Turns the game-wide torch on, or retunes the one already installed.
 *
 * `light` is a partial light record, so a caller can change the cone without restating the colour,
 * and the profile supplies whatever is left. Returns the stored setting.
 */
export function setFlashlight(project, { enabled = true, key, light } = {}) {
  const current = flashlightConfig(project);
  const next = { enabled, key: key ?? current?.key ?? FLASHLIGHT_KEY,
    light: flashlightLight({ ...(current?.light || {}), ...(light || {}) }) };
  project.flashlight = next;
  return next;
}

/** Removes the setting. Returns whether anything was there. */
export function clearFlashlight(project) {
  if (project.flashlight === undefined) return false;
  delete project.flashlight;
  return true;
}

/**
 * Whether a rule switches the beam.
 *
 * The answer decides who owns the key: the rule, or the engine's own per-frame toggle. It has to
 * follow what actually *runs*, so a rule whose sheet, event or group is switched off does not
 * count — the runtime skips a disabled group (`stepRuntime`'s group check) and stops at a switched
 * off rule before it reaches its sub-events, and holding the key for a rule that never fires left
 * the torch with no key at all.
 */
export function flashlightScripted(project) {
  const groups = new Map((project?.eventGroups || []).map(group => [group.id, group.enabled !== false]));
  const live = new Set((project?.eventSheets || []).filter(sheet => sheet?.enabled !== false).map(sheet => sheet.id));
  const byId = new Map((project?.events || []).map(event => [event.id, event]));
  // A sub-rule only runs when every rule above it does, because the runtime leaves the branch at the
  // first one that does not.
  const reachable = event => {
    for (let current = event; current; current = current.parentId ? byId.get(current.parentId) : null)
      if (current.enabled === false) return false;
    return true;
  };
  return (project?.events || []).some(event => event?.enabled !== false && live.has(event.sheetId) &&
    (!event.groupId || groups.get(event.groupId)) && reachable(event) &&
    (event.actions || []).some(action => action?.type === 'flashlightToggle'));
}

/**
 * The runtime's copy of the setting: what is needed to draw and toggle the beam, and nothing that
 * belongs to a map. A carried `on` survives a level change and a save; a fresh run starts dark.
 */
export function createFlashlightState(project, previous = null) {
  const config = flashlightConfig(project);
  if (!config) return null;
  // `scripted` is derived from the project every time it is needed, never carried: it is not part
  // of the save, and the project a save is loaded into may have different rules from the one that
  // wrote it (see `restoreGameSave`).
  return { on: Boolean(previous?.on), key: config.key, scripted: flashlightScripted(project),
    light: { ...config.light, attenuation: { ...config.light.attenuation } } };
}

/**
 * One frame of the torch's own input. The key is the game's input, so a menu with the cursor up
 * swallows it the way it swallows every other control.
 */
export function toggleFlashlight(state, pressed, { cursor = false } = {}) {
  const flashlight = state?.flashlight;
  if (!flashlight || cursor || !pressed?.has(flashlight.key)) return false;
  flashlight.on = !flashlight.on;
  return true;
}

const rendererPoint = vector => ({ x: vector[0], y: vector[2], z: vector[1] });

/**
 * The beam this frame, as the renderer's light manager takes a lamp: settings, a position and a
 * direction in renderer space (x along map x, y up, z along map y). Null when the torch is off.
 *
 * The pose comes from the drawn view (`state.viewPose`) rather than the simulated player, so the
 * beam is attached to the camera that is actually on screen instead of lagging it by a tic, and it
 * is placed along the player's own up axis so a wall-walker's torch hangs off their head rather
 * than out of their feet. The beam is then aimed at the point the view is looking at half its
 * range away: a lamp hung to the left of the eye lands on the crosshair, which is X-Ray's
 * `m_delta_h` written as the aim it describes rather than as an angle to subtract.
 */
export function flashlightBeam(state) {
  const flashlight = state?.flashlight;
  if (!flashlight || !flashlight.on) return null;
  const view = state.viewPose || state.player;
  if (!view) return null;
  const feet = Number.isFinite(view.z) ? view.z
    : sectorAt(state.sectors || [], Number(view.x) || 0, Number(view.y) || 0)?.floorHeight ?? 0;
  const eye = eyePosition(view, feet);
  const { up, forward, right } = playerBasis(view.up);
  const angle = Number.isFinite(view.angle) ? view.angle : 0;
  const heading = normalise(add(scale(forward, Math.cos(angle)), scale(right, Math.sin(angle))));
  const left = normalise([up[1] * heading[2] - up[2] * heading[1],
    up[2] * heading[0] - up[0] * heading[2], up[0] * heading[1] - up[1] * heading[0]]);
  const position = add(add(add(eye, scale(left, FLASHLIGHT_OFFSET.left)), scale(up, FLASHLIGHT_OFFSET.up)),
    scale(heading, -FLASHLIGHT_OFFSET.back));
  const look = viewDirection(view);
  const settings = lightSettings({ ...flashlight.light, height: 0 });
  const target = add(eye, scale(look, settings.radius / 2));
  const towards = subtract(target, position);
  const direction = magnitude(towards) > 1e-6 ? normalise(towards) : look;
  return { id: FLASHLIGHT_ID, settings, position: rendererPoint(position), direction: rendererPoint(direction) };
}

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const finite = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

/** The project validator's check of the game-wide setting. */
export function validateFlashlight(config) {
  if (config === undefined) return;
  assert(config && typeof config === 'object' && !Array.isArray(config), 'Flashlight must be an object');
  for (const key of Object.keys(config)) assert(['enabled', 'key', 'light'].includes(key), `Unknown flashlight field ${key}`);
  assert(typeof config.enabled === 'boolean', 'Flashlight enabled must be a boolean');
  if (config.key !== undefined) assert(INPUT_KEYS.includes(config.key), `Unknown flashlight key ${config.key}`);
  if (config.light === undefined) return;
  const light = config.light;
  assert(light && typeof light === 'object' && !Array.isArray(light), 'Flashlight light must be an object');
  for (const key of Object.keys(light)) assert(LIGHT_KEYS.includes(key), `Unknown flashlight light field ${key}`);
  if (light.color !== undefined) assert(/^#[0-9a-f]{6}$/i.test(String(light.color)), 'Flashlight colour must be #rrggbb');
  if (light.intensity !== undefined) assert(finite(light.intensity, 0, 10), 'Flashlight intensity must be between 0 and 10');
  if (light.radius !== undefined) assert(finite(light.radius, 1, 8192), 'Flashlight radius must be between 1 and 8192');
  if (light.cone !== undefined) assert(finite(light.cone, 1, 180), 'Flashlight cone must be between 1 and 180 degrees');
  if (light.shadows !== undefined) assert(typeof light.shadows === 'boolean', 'Flashlight shadows must be a boolean');
  if (light.attenuation === undefined) return;
  const attenuation = light.attenuation;
  assert(attenuation && typeof attenuation === 'object' && !Array.isArray(attenuation),
    'Flashlight attenuation must be an object');
  for (const key of Object.keys(attenuation)) {
    assert(ATTENUATION_KEYS.includes(key), `Unknown flashlight attenuation field ${key}`);
    assert(finite(attenuation[key], 0, 1000), `Flashlight attenuation ${key} must be between 0 and 1000`);
  }
}
