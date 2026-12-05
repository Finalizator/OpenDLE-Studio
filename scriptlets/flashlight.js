import { findScriptletSheet, installScriptletRules, removeScriptletSheet, scriptletRuleCount } from '../shared/scriptlets.js';
import { EYE_HEIGHT } from '../shared/gravity.js';

export const FLASHLIGHT_SHEET = 'Flashlight';
const ID = 'flashlight';
/** The lamp the scriptlet owns. Named so a releaser can find it without a second record. */
export const FLASHLIGHT_LIGHT = 'engine_flashlight';
export const FLASHLIGHT_VARIABLE = 'flashlight';
/** How far in front of the eye the lamp rides, in map units: 16 reads as carried, not bolted to the nose. */
export const FLASHLIGHT_REACH = 16;
/**
 * What the beam looks like: a narrow, warm cone that reaches across a Doom room.
 *
 * The numbers are X-Ray's, in map units: attenuation is a quadratic falloff, so the beam is bright
 * at arm's length (about 1.2 at 64 units), half strength at 128 and nearly gone by 512. Intensity
 * 7 was the first guess and it blew every surface it touched to white; 2.5 keeps a wall readable
 * inside the beam and still lights a room-corner clearly.
 */
export const FLASHLIGHT_PROFILE = Object.freeze({ color: '#fff3d6', intensity: 2.5, radius: 640, cone: 34, height: 0,
  // What stands in front of the beam stops it: the renderer keeps a depth map of the level from the
  // lamp's own point of view and draws no light behind whatever that map records.
  shadows: true });

/**
 * A flashlight on F: a real dynamic light carried by the player.
 *
 * The light is an ordinary light object the scriptlet places, so it is editable like any other —
 * change its cone, colour or radius in the inspector and the beam changes. Two rules drive it:
 * the toggle writes a project variable, and a per-tick rule parks the lamp at the player's eyes
 * and points it where the player faces. `setLight` turns it on and off by setting its intensity,
 * which is the same number the renderer's importance budget reads, so a flashlight that is off
 * costs nothing.
 *
 * The beam follows the player's facing *and* their pitch: the follow rule tilts the lamp, and a
 * light's direction is `(cos p·cos h, sin p, cos p·sin h)` — the same formula the view uses — so
 * looking down lights the floor in front of you instead of casting a level beam through it.
 */
export function installFlashlight(project) {
  const player = (project.map.entities || []).find(entity => entity.type === 'player');
  const playerId = player?.id || '$player';
  const light = ensureFlashlight(project, player);
  // The toggle is read by the follow rule, so the variable has to exist before the first frame.
  project.variables = { ...(project.variables || {}) };
  if (project.variables[FLASHLIGHT_VARIABLE] === undefined) project.variables[FLASHLIGHT_VARIABLE] = 0;
  const read = name => `property("${playerId}","${name}")`;
  const rules = [
    { name: 'flashlight_hint', condition: { type: 'onStart' }, conditions: [], once: true,
      actions: [{ type: 'showMessage', message: 'Flashlight: press F to switch the beam on or off.' }] },
    { name: 'flashlight_toggle', condition: { type: 'keyPressed', key: 'KeyF' }, conditions: [],
      actions: [{ type: 'setVariable', variable: FLASHLIGHT_VARIABLE, value: { expr: `global("${FLASHLIGHT_VARIABLE}") > 0 ? 0 : 1` } }] },
    // Every tick the lamp is parked on the player and pointed the way they face, so it reads as
    // carried rather than placed. The eye height is the player's own z plus a little, matching
    // where the view is drawn from.
    //
    // It also rides `FLASHLIGHT_REACH` units in front of the eye, like a torch held out rather than
    // a lamp bolted between the eyes. The offset is invisible in the beam and it is the difference
    // between light that starts at the nose and light that is carried.
    { name: 'flashlight_follow', condition: { type: 'always' }, conditions: [], actions: [
      { type: 'setEntityPosition', entityId: light,
        x: { expr: `${read('x')} + ${FLASHLIGHT_REACH} * cos(${read('angle')} * pi / 180)` },
        y: { expr: `${read('y')} + ${FLASHLIGHT_REACH} * sin(${read('angle')} * pi / 180)` },
        // The player's z is their feet, and the view is drawn `EYE_HEIGHT` above it. The lamp goes
        // to the eye, and `light.height` 0 stops `lightPosition` from hanging it another 48 units
        // up on top of that — the two offsets together are what put the beam a metre over the
        // player's head, and then, when only one was left, out of the player's knees.
        z: { expr: `${read('z')} + ${EYE_HEIGHT}` } },
      { type: 'rotateEntity', entityId: light, angle: { expr: read('angle') } },
      // Looking up or down aims the beam too, or a flashlight would shine level at knee height
      // whatever the player does.
      { type: 'setEntityTilt', entityId: light, pitch: { expr: read('pitch') }, roll: 0 },
      { type: 'setLight', entityId: light, intensity: { expr: `global("${FLASHLIGHT_VARIABLE}") > 0 ? ${FLASHLIGHT_PROFILE.intensity} : 0` } },
    ] },
  ];
  return installScriptletRules(project, { id: ID, name: FLASHLIGHT_SHEET, sheetId: 'engine_flashlight_sheet' },
    rules.map(rule => ({ ...rule, id: `engine_${rule.name}` })));
}

/** The lamp object, created once and reused when the scriptlet is reinstalled. */
function ensureFlashlight(project, player) {
  project.map.entities ||= [];
  const existing = project.map.entities.find(entity => entity.id === FLASHLIGHT_LIGHT);
  if (existing) return existing.id;
  let id = FLASHLIGHT_LIGHT, suffix = 1;
  while (project.map.entities.some(entity => entity.id === id)) id = `${FLASHLIGHT_LIGHT}_${suffix++}`;
  project.map.entities.push({
    id, name: 'Flashlight', type: 'light',
    x: Number(player?.x) || 0, y: Number(player?.y) || 0, angle: Number(player?.angle) || 0,
    // Off until F is pressed: intensity 0 is also what keeps it out of the renderer's budget.
    light: { ...FLASHLIGHT_PROFILE, intensity: 0 },
  });
  return id;
}

export function removeFlashlight(project) {
  const removed = removeScriptletSheet(project, FLASHLIGHT_SHEET, ID);
  // The lamp goes with the rules: a light nobody drives would otherwise sit in the map at zero
  // intensity, and the author would have to find it to get rid of it.
  project.map.entities = (project.map.entities || []).filter(entity =>
    !(entity.id === FLASHLIGHT_LIGHT && entity.name === 'Flashlight' && entity.type === 'light'));
  return removed;
}

export default {
  id: ID,
  name: 'Flashlight',
  summary: 'Carry a dynamic light: press F to switch a focused beam on and off.',
  detail: 'Adds a "Flashlight" engine sheet and the light object it drives. Press F to toggle a warm cone that follows the player\'s position and facing; the lamp is an ordinary light object, so its colour, radius and cone are editable, and lowering the room\'s light level or the Environment tab\'s Brush light makes the beam easy to see, and an off beam costs the renderer nothing. Uses the setLight action, so it works in any project with the standard engine actions.',
  rules: 3,
  install: installFlashlight,
  remove: removeFlashlight,
  installed(project) { return scriptletRuleCount(project, FLASHLIGHT_SHEET, ID); },
  present(project) { return Boolean(findScriptletSheet(project, FLASHLIGHT_SHEET, ID)); },
};
