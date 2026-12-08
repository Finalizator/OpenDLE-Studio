import { findScriptletSheet, installScriptletRules, removeScriptletSheet, scriptletRuleCount } from '../shared/scriptlets.js';
import { hudElement, installDefaultHUD, MAX_HUD_ELEMENTS, MAX_HUD_SCREENS, removeHUDElements, removeHUDScreens } from '../shared/hud.js';
import { projectIds } from '../shared/project-ids.js';

const ID = 'fps-counter';
const SHEET = 'FPS counter (top-right)';
const SCREEN_FIELD = 'fpsCounterScreenId';
const ELEMENTS_FIELD = 'fpsCounterElementIds';

function clearCounter(project) {
  const screenId = project[SCREEN_FIELD];
  const elementIds = project[ELEMENTS_FIELD] || [];
  if (project.hud && elementIds.length) removeHUDElements(project, elementIds);
  if (project.hud && screenId) removeHUDScreens(project, screenId);
  delete project[SCREEN_FIELD];
  delete project[ELEMENTS_FIELD];
}

function allocateName(used) {
  let name = 'FPS Counter', suffix = 2;
  while (used.has(name)) name = `FPS Counter ${suffix++}`;
  used.add(name);
  return name;
}

export function installFPSCounterScriptlet(project) {
  findScriptletSheet(project, SHEET, ID);
  if (!project.hud) installDefaultHUD(project);
  const oldScreen = project[SCREEN_FIELD];
  const oldElements = project[ELEMENTS_FIELD] || [];
  if ((project.hud.screens || []).length - Number((project.hud.screens || []).some(screen => screen.id === oldScreen)) >= MAX_HUD_SCREENS)
    throw new Error(`The HUD already has ${MAX_HUD_SCREENS} screens.`);
  if (project.hud.elements.length - oldElements.length + 2 > MAX_HUD_ELEMENTS)
    throw new Error(`The HUD is full; the FPS counter needs two elements.`);
  clearCounter(project);

  const used = projectIds(project);
  for (const screen of project.hud.screens || []) used.add(screen.id);
  const allocate = base => {
    let value = base, suffix = 1;
    while (used.has(value)) value = `${base}_${suffix++}`;
    used.add(value);
    return value;
  };
  const screenId = allocate('hud_fps_counter_screen');
  const panelId = allocate('hud_fps_counter_panel');
  const textId = allocate('hud_fps_counter_text');
  const names = new Set((project.hud.screens || []).map(screen => screen.name));
  project.hud.screens ||= [];
  project.hud.screens.push({ id: screenId, name: allocateName(names), visible: false });
  project.hud.elements.push(
    { ...hudElement(panelId, 'panel', 'FPS counter background'), screenId,
      anchors: { left: 1, top: 0, right: 1, bottom: 0 }, x: -8, y: 8, width: 72, height: 22,
      pivotX: 1, pivotY: 0, background: '#00000099', z: 100 },
    { ...hudElement(textId, 'text', 'FPS counter value'), screenId,
      anchors: { left: 1, top: 0, right: 1, bottom: 0 }, x: -14, y: 8, width: 60, height: 22,
      pivotX: 1, pivotY: 0, text: 'FPS {fps}', fontSize: 14, align: 'right', color: '#ffffff', z: 101 },
  );
  project[SCREEN_FIELD] = screenId;
  project[ELEMENTS_FIELD] = [panelId, textId];
  return installScriptletRules(project, { id: ID, name: SHEET, sheetId: 'engine_fps_counter', phase: 'afterPhysics', scope: 'game' }, [
    { id: 'engine_fps_counter_start', name: 'fps_counter_start', condition: { type: 'onStart' }, conditions: [],
      actions: [{ type: 'showHudScreen', screen: screenId, mode: 'show' }] },
  ]);
}

export function removeFPSCounterScriptlet(project) {
  const removed = removeScriptletSheet(project, SHEET, ID);
  const hadCounter = Boolean(project[SCREEN_FIELD] || project[ELEMENTS_FIELD]?.length);
  clearCounter(project);
  return removed || hadCounter;
}

export default {
  id: ID,
  name: 'FPS counter (top-right)',
  summary: 'Show a compact live frame-rate counter in the top-right corner.',
  detail: 'Adds an editable HUD screen with a small FPS readout. It can be installed with Free camera (hide gameplay UI), which keeps this screen visible when hiding the rest of the HUD.',
  rules: 1,
  install: installFPSCounterScriptlet,
  remove: removeFPSCounterScriptlet,
  installed(project) { return scriptletRuleCount(project, SHEET, ID); },
  present(project) { return Boolean(findScriptletSheet(project, SHEET, ID)) || Boolean(project[SCREEN_FIELD]); },
};
