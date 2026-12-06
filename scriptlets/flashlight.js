import { findScriptletSheet, installScriptletRules, removeScriptletSheet, scriptletRuleCount } from '../shared/scriptlets.js';
import { FLASHLIGHT_HINT, FLASHLIGHT_PROFILE, clearFlashlight, flashlightConfig, setFlashlight } from '../shared/flashlight.js';

export const FLASHLIGHT_SHEET = 'Flashlight';
const ID = 'flashlight';
/**
 * The light the first version of this scriptlet placed in the map, and the variable its toggle rule
 * wrote. Both are retired: the beam is the engine's now, and a project installed before that still
 * carries them until it is reinstalled, which is why installing and removing clean them up.
 */
export const FLASHLIGHT_LIGHT = 'engine_flashlight';
export const FLASHLIGHT_VARIABLE = 'flashlight';

/** The lamp records an older install left in this map. */
function legacyLamps(project) {
  return (project.map.entities || []).filter(entity => entity.type === 'light'
    && (entity.id === FLASHLIGHT_LIGHT || entity.id.startsWith(`${FLASHLIGHT_LIGHT}_`)));
}

function retireLegacy(project) {
  const lamps = legacyLamps(project);
  if (lamps.length) project.map.entities = project.map.entities.filter(entity => !lamps.includes(entity));
  if (project.variables && Object.hasOwn(project.variables, FLASHLIGHT_VARIABLE)) delete project.variables[FLASHLIGHT_VARIABLE];
  return lamps;
}

/**
 * Gives the game a flashlight: a real dynamic light carried by the player on F.
 *
 * The beam itself is the engine's (`shared/flashlight.js`), not a lamp placed in this map, so it
 * works on every level of the game and travels with the player through a level change. What the
 * scriptlet installs is the game-wide setting plus the one-time hint a player reads, and what an
 * older install left behind — a lamp thing and the variable its toggle rule drove — is retired
 * here, keeping whatever the author had tuned the lamp to.
 */
export function installFlashlight(project) {
  const [legacy] = legacyLamps(project);
  const current = flashlightConfig(project);
  // A lamp an author tuned (its radius, colour, cone) is the profile they chose, so it survives the
  // move into the project's own setting instead of being reset to the shipped numbers.
  setFlashlight(project, { enabled: true,
    light: legacy?.light ? { ...legacy.light, intensity: legacy.light.intensity || FLASHLIGHT_PROFILE.intensity } : current?.light });
  retireLegacy(project);
  // The hint is a rule so a mapper can reword or delete it; nothing else is. `installScriptletRules`
  // replaces this sheet's rules and keeps its settings on a reinstall.
  return installScriptletRules(project, { id: ID, name: FLASHLIGHT_SHEET, sheetId: 'engine_flashlight_sheet' }, [
    { id: 'engine_flashlight_hint', name: 'flashlight_hint', condition: { type: 'onStart' }, conditions: [],
      once: true, actions: [{ type: 'showMessage', message: FLASHLIGHT_HINT }] },
  ]);
}

export function removeFlashlight(project) {
  const removed = removeScriptletSheet(project, FLASHLIGHT_SHEET, ID);
  const cleared = clearFlashlight(project);
  const retired = retireLegacy(project);
  return removed || cleared || retired.length > 0;
}

export default {
  id: ID,
  name: 'Flashlight',
  summary: 'Give the player a torch on F: a focused dynamic beam that every level of the game carries.',
  detail: 'Installs a game-wide flashlight: press F to switch a warm cone on and off, and the beam is carried through level changes and saved games like the rest of the player\'s loadout. It is the engine\'s own light, so it is stopped by whatever stands in front of it, lights the brush walls of a hand-drawn room, and costs the renderer nothing while it is off. Colour, reach, cone and shadows are edited in the Environment tab; the one rule this installs is the hint on the first map.',
  rules: 1,
  install: installFlashlight,
  remove: removeFlashlight,
  installed(project) { return scriptletRuleCount(project, FLASHLIGHT_SHEET, ID); },
  present(project) { return Boolean(flashlightConfig(project)) || Boolean(findScriptletSheet(project, FLASHLIGHT_SHEET, ID)); },
};
