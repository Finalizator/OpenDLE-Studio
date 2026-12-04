import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { installDefaultHUD, hudText } from '../shared/hud.js';

// The default HUD's field labelled AMMO read `{bullets}` — the bullet reserve — instead of the
// engine's `ammo` binding (the selected weapon's ammo, empty for melee), so it showed 50 while a
// shotgun was in hand and never moved when the shotgun fired. Its shot feedback watched the same
// single stat, so only the pistol and chaingun pulsed the crosshair.
test('hunt1861 hud 02: the default HUD ammo readout and shot feedback follow the weapon in hand', () => {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  installDefaultHUD(project);
  validateProject(project);
  const field = project.hud.elements.find(element => element.name === 'AMMO value');
  const crosshair = project.hud.elements.find(element => element.name === 'Crosshair');
  const state = createRuntime(project);
  const step = (keys = new Set()) => stepRuntime(project, state, 1 / 35, new Set(keys), new Set(keys));
  const text = () => hudText(state.hudState.elements.get(field.id), state);
  project.events.push({ id: 'own_shotgun', name: 'own shotgun', enabled: true, once: false,
    condition: { type: 'keyPressed', key: 'KeyF' },
    actions: [{ type: 'setWeaponOwned', weapon: 'shotgun', owned: 'yes' }, { type: 'selectWeapon', weapon: 'shotgun' },
      { type: 'addAmmo', ammo: 'shells', amount: 8 }] });
  step();
  assert.equal(state.inventory.selectedWeapon, 'pistol');
  assert.equal(text(), '50', 'the pistol draws its bullets');
  step(new Set(['KeyF'])); step();
  assert.equal(state.inventory.selectedWeapon, 'shotgun');
  assert.equal(state.playerStats.bullets, 50);
  assert.equal(text(), '8', 'the field follows the shotgun into the player\u2019s hands');
  for (let i = 0; i < 30; i++) step();
  assert.equal(state.hudState.elements.get(crosshair.id).opacity, 1);
  step(new Set(['Mouse0']));
  assert.equal(state.playerStats.shells, 7, 'the shotgun fired a shell');
  // The stat sampler observes the change on the next evaluation, the frame after the shot.
  step();
  assert.ok(state.hudState.elements.get(crosshair.id).opacity < .9, 'a shot with any ammo pulses the crosshair');
  for (let i = 0; i < 30; i++) step();
  assert.equal(state.hudState.elements.get(crosshair.id).opacity, 1);
  // Melee has no ammo to count, exactly as the imported status bar draws it.
  project.events.push({ id: 'own_fist', name: 'own fist', enabled: true, once: false,
    condition: { type: 'keyPressed', key: 'KeyE' }, actions: [{ type: 'selectWeapon', weapon: 'fist' }] });
  step(new Set(['KeyE'])); step();
  assert.equal(state.inventory.selectedWeapon, 'fist');
  assert.equal(text(), '', 'a melee weapon draws no ammo count');
});
