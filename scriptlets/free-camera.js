import { installScriptletRules, removeScriptletSheet, scriptletRuleCount, findScriptletSheet } from '../shared/scriptlets.js';
import { installDefaultHUD, MAIN_HUD_SCREEN } from '../shared/hud.js';

const ID = 'free-camera';
const SHEET = 'Free camera (hide gameplay UI)';
const FPS_SCREEN_FIELD = 'fpsCounterScreenId';
const SPEED = 600;

export function installFreeCameraScriptlet(project) {
  findScriptletSheet(project, SHEET, ID);
  if (!project.hud) installDefaultHUD(project);
  const screens = [MAIN_HUD_SCREEN, ...(project.hud.screens || []).map(screen => screen.id)]
    .filter(screen => screen !== project[FPS_SCREEN_FIELD]);
  const hideHud = screens.map(screen => ({ type: 'showHudScreen', screen, mode: 'hide' }));
  return installScriptletRules(project, { id: ID, name: SHEET, sheetId: 'engine_free_camera', phase: 'afterPhysics', scope: 'game' }, [
    { id: 'engine_free_camera_start', name: 'free_camera_start', condition: { type: 'onStart' }, conditions: [],
      actions: [...hideHud, { type: 'setFreeCamera', enabled: 'yes', speed: SPEED }] },
    { id: 'engine_free_camera_toggle', name: 'free_camera_toggle', condition: { type: 'keyPressed', key: 'F2' }, conditions: [],
      actions: [{ type: 'setFreeCamera', enabled: 'toggle', speed: SPEED }] },
  ]);
}

export function removeFreeCameraScriptlet(project) {
  return removeScriptletSheet(project, SHEET, ID);
}

export default {
  id: ID,
  name: 'Free camera (hide gameplay UI)',
  summary: 'Hide gameplay HUD screens and start in a free-flying camera.',
  detail: 'Hides the main HUD and existing custom HUD screens when gameplay starts, while leaving the FPS Counter screen visible if installed. '
    + 'The free camera moves with WASD, looks with the mouse, rises with Space, descends with either Control key, and moves faster while Shift is held. '
    + 'Press F2 to toggle free flight; removing this scriptlet restores the normal camera controls and HUD on the next play.',
  rules: 2,
  install: installFreeCameraScriptlet,
  remove: removeFreeCameraScriptlet,
  installed(project) { return scriptletRuleCount(project, SHEET, ID); },
  present(project) { return Boolean(findScriptletSheet(project, SHEET, ID)); },
};
