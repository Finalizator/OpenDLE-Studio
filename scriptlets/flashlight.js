import { findScriptletSheet, installScriptletRules, removeScriptletSheet, scriptletRuleCount } from '../shared/scriptlets.js';
import { EYE_HEIGHT } from '../shared/gravity.js';

export const FLASHLIGHT_SHEET = 'Flashlight';
const ID = 'flashlight';
/** The lamp the scriptlet owns. Named so a releaser can find it without a second record. */
export const FLASHLIGHT_LIGHT = 'engine_flashlight';
export const FLASHLIGHT_VARIABLE = 'flashlight';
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
export const FLASHLIGHT_PROFILE = Object.freeze({ color: '#fff3d6', intensity: 2.5, radius: 1280, cone: 34, height: 0,
  attenuation: Object.freeze({ constant: 1, linear: 0, quadratic: .06 }),
  // What stands in front of the beam stops it: the renderer keeps a depth map of the level from the
  // lamp's own point of view and draws no light behind whatever that map records.
  shadows: true });

/** Degrees the beam is yawed right so it meets the view axis at half its range (`m_delta_h`). */
export const FLASHLIGHT_CONVERGE = Number((Math.atan(FLASHLIGHT_OFFSET.left / (FLASHLIGHT_PROFILE.radius / 2)) * 180 / Math.PI).toFixed(3));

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
    // carried rather than placed: at the eye, moved by `FLASHLIGHT_OFFSET` to the left, up and
    // back, the way X-Ray hangs its torch off the actor's head.
    { name: 'flashlight_follow', condition: { type: 'always' }, conditions: [], actions: [
      { type: 'setEntityPosition', entityId: light,
        x: { expr: `${read('x')} - ${FLASHLIGHT_OFFSET.back} * cos(${read('angle')} * pi / 180) - ${FLASHLIGHT_OFFSET.left} * sin(${read('angle')} * pi / 180)` },
        y: { expr: `${read('y')} - ${FLASHLIGHT_OFFSET.back} * sin(${read('angle')} * pi / 180) + ${FLASHLIGHT_OFFSET.left} * cos(${read('angle')} * pi / 180)` },
        // The player's z is their feet, and the view is drawn `EYE_HEIGHT` above it. The lamp goes
        // to the eye, and `light.height` 0 stops `lightPosition` from hanging it another 48 units
        // up on top of that — the two offsets together are what put the beam a metre over the
        // player's head, and then, when only one was left, out of the player's knees.
        z: { expr: `${read('z')} + ${EYE_HEIGHT + FLASHLIGHT_OFFSET.up}` } },
      // X-Ray's `m_delta_h`: the beam is turned back towards the view axis so a lamp hung to the
      // left still lands on the crosshair, crossing it at half the beam's range.
      { type: 'rotateEntity', entityId: light, angle: { expr: `${read('angle')} - ${FLASHLIGHT_CONVERGE}` } },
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
  if (existing) {
    // A lamp still on the first shipped range (ten metres, X-Ray's default `a2 = 1`) was never
    // tuned by hand: it takes the current reach. Anything the author changed is left alone.
    if (existing.light && existing.light.radius === 640 && existing.light.attenuation === undefined) {
      existing.light.radius = FLASHLIGHT_PROFILE.radius;
      existing.light.attenuation = { ...FLASHLIGHT_PROFILE.attenuation };
    }
    return existing.id;
  }
  let id = FLASHLIGHT_LIGHT, suffix = 1;
  while (project.map.entities.some(entity => entity.id === id)) id = `${FLASHLIGHT_LIGHT}_${suffix++}`;
  project.map.entities.push({
    id, name: 'Flashlight', type: 'light',
    x: Number(player?.x) || 0, y: Number(player?.y) || 0, angle: Number(player?.angle) || 0,
    // Off until F is pressed: intensity 0 is also what keeps it out of the renderer's budget.
    light: { ...FLASHLIGHT_PROFILE, attenuation: { ...FLASHLIGHT_PROFILE.attenuation }, intensity: 0 },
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
