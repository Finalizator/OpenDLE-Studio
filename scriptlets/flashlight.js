import { findScriptletSheet, installScriptletRules, removeScriptletSheet, scriptletRuleCount } from '../shared/scriptlets.js';
import { FLASHLIGHT_HINT, FLASHLIGHT_KEY, FLASHLIGHT_PROFILE, clearFlashlight, flashlightConfig, setFlashlight } from '../shared/flashlight.js';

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
 * The light is the engine's (`shared/flashlight.js`) — not a lamp placed in this map — so it is in
 * the player's hand on every level. The *scripts* are real too: the sheet is installed with
 * `scope: 'game'`, so its rules run on every map of the game, and they address the torch by name
 * (`flashlightToggle`, `flashlightSet`) instead of by a map object that only exists on one level.
 * That keeps the feature editable in the event sheet, the way every other engine rule is.
 *
 * What an older install left behind — a lamp thing and the variable its toggle rule drove — is
 * retired here, keeping whatever the author had tuned the lamp to.
 */
export function installFlashlight(project) {
  const [legacy] = legacyLamps(project);
  const current = flashlightConfig(project);
  // A lamp an author tuned (its radius, colour, cone) is the profile they chose, so it survives the
  // move into the project's own setting instead of being reset to the shipped numbers.
  setFlashlight(project, { enabled: true,
    light: legacy?.light ? { ...legacy.light, intensity: legacy.light.intensity || FLASHLIGHT_PROFILE.intensity } : current?.light });
  retireLegacy(project);
  const config = flashlightConfig(project);
  const light = config?.light || FLASHLIGHT_PROFILE;
  // `installScriptletRules` replaces this sheet's rules and keeps its settings on a reinstall.
  return installScriptletRules(project,
    { id: ID, name: FLASHLIGHT_SHEET, sheetId: 'engine_flashlight_sheet', scope: 'game' }, [
      { id: 'engine_flashlight_hint', name: 'flashlight_hint', condition: { type: 'onStart' }, conditions: [],
        once: true, actions: [{ type: 'showMessage', message: FLASHLIGHT_HINT }] },
      // The beam's own numbers, written out as a rule: this is the visual half, editable per game.
      { id: 'engine_flashlight_beam', name: 'flashlight_beam', condition: { type: 'onStart' }, conditions: [],
        once: true, actions: [{ type: 'flashlightSet', color: light.color, intensity: light.intensity,
          radius: light.radius, cone: light.cone, shadows: light.shadows ? 'yes' : 'no' }] },
      // The key is the setting's key, so the Environment tab and this rule agree at install time;
      // the rule is the script, so changing the key here is what the game listens to.
      { id: 'engine_flashlight_toggle', name: 'flashlight_toggle',
        condition: { type: 'keyPressed', key: config?.key || FLASHLIGHT_KEY }, conditions: [],
        actions: [{ type: 'flashlightToggle' }] },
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
  summary: 'Give the player a torch on F: a focused dynamic beam, scripted by a sheet that runs on every level.',
  detail: 'Installs a game-wide flashlight: press F to switch a warm cone on and off, and the beam is carried through level changes and saved games like the rest of the player\'s loadout. The light is the engine\'s own, so it is stopped by whatever stands in front of it, lights the brush walls of a hand-drawn room, and costs the renderer nothing while it is off. Its sheet runs on every level of the game and holds the scripts: the hint, the beam\'s colour/reach/cone/shadows, and the key that switches it. Edit them there like any other rule; the Environment tab writes the same setting.',
  rules: 3,
  install: installFlashlight,
  remove: removeFlashlight,
  installed(project) { return scriptletRuleCount(project, FLASHLIGHT_SHEET, ID); },
  present(project) { return Boolean(flashlightConfig(project)) || Boolean(findScriptletSheet(project, FLASHLIGHT_SHEET, ID)); },
};
