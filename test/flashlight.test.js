import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { installFlashlight, removeFlashlight, FLASHLIGHT_SHEET, FLASHLIGHT_LIGHT, FLASHLIGHT_PROFILE, FLASHLIGHT_OFFSET, FLASHLIGHT_CONVERGE, FLASHLIGHT_VARIABLE } from '../scriptlets/flashlight.js';
import { selectLights, lightSettings, lightPosition, lightDirection } from '../shared/dynamic-lights.js';
import { EYE_HEIGHT } from '../shared/gravity.js';

/** The starter project with the scriptlet installed, stepped like the game steps it. */
function scene(t) {
  const project = createProject();
  project.events = [];
  installFlashlight(project);
  validateProject(project);
  const state = createRuntime(project);
  const tick = (count = 1, { keys = new Set(), pressed = new Set() } = {}) => {
    for (let index = 0; index < count; index++) stepRuntime(project, state, 1 / 60, keys, index === 0 ? pressed : new Set());
  };
  return { project, state, tick };
}

// The runtime works on its own copies: the light a rule moves is in `state.entities`.
const lamp = state => state.entities.find(entity => entity.id === FLASHLIGHT_LIGHT);
const playerEntity = state => state.entities.find(entity => entity.type === 'player');

test('the scriptlet installs one editable light and a sheet of three rules', () => {
  const { project, state } = scene();
  const light = lamp(state);
  assert.equal(light.type, 'light');
  assert.equal(light.light.intensity, 0, 'a beam nobody switched on does not light the map');
  assert.equal(light.light.cone < 180, true, 'it is a cone, not a bulb');
  assert.equal(project.variables[FLASHLIGHT_VARIABLE], 0);
  const sheet = project.eventSheets.find(item => item.name === FLASHLIGHT_SHEET);
  assert.ok(sheet);
  assert.equal(project.events.filter(event => event.sheetId === sheet.id).length, 3);
  // Reinstalling is idempotent: no second lamp, no duplicated rules.
  installFlashlight(project);
  validateProject(project);
  assert.equal(project.map.entities.filter(entity => entity.id.startsWith(FLASHLIGHT_LIGHT)).length, 1);
  assert.equal(project.events.filter(event => event.sheetId === sheet.id).length, 3);
  assert.equal(removeFlashlight(project), true);
  assert.equal(lamp({ entities: project.map.entities }), undefined, 'removing the scriptlet takes its lamp with it');
});

test('reinstalling gives an untuned lamp from the first release the current reach, and leaves a tuned one alone', () => {
  const project = createProject();
  project.events = [];
  installFlashlight(project);
  const installed = project.map.entities.find(entity => entity.id === FLASHLIGHT_LIGHT);
  installed.light.radius = 640;
  delete installed.light.attenuation;
  installFlashlight(project);
  validateProject(project);
  assert.equal(installed.light.radius, FLASHLIGHT_PROFILE.radius);
  assert.deepEqual(installed.light.attenuation, FLASHLIGHT_PROFILE.attenuation);
  assert.notEqual(installed.light.attenuation, FLASHLIGHT_PROFILE.attenuation, 'a copy, not the frozen profile');
  installed.light.radius = 500;
  installFlashlight(project);
  assert.equal(installed.light.radius, 500, 'a radius the author chose is kept');
});

test('F switches the beam on, and the lamp follows the player', t => {
  const { state, tick } = scene(t);
  // Turn the player and walk a little, so a lamp stuck at its authored position would show. The
  // runtime's own player is the one rules read; its angle is radians and the step writes the
  // entity the rules see.
  state.player.x = 40; state.player.y = -20; state.player.angle = Math.PI / 2;
  tick(1, { pressed: new Set(['KeyF']) });
  tick(2);
  const light = lamp(state);
  assert.equal(state.variables[FLASHLIGHT_VARIABLE], 1, 'the variable records the toggle');
  assert.equal(light.light.intensity, FLASHLIGHT_PROFILE.intensity, 'the beam is on');
  // Carried, not left where it was authored — and hung off the eye the way X-Ray hangs its torch:
  // to the left, up and behind, so its shadows are visible and it never ends up inside a wall the
  // player is pressed against. Facing +y, "left" is -x and "back" is -y.
  assert.equal(Math.round(light.x), 40 - FLASHLIGHT_OFFSET.left, 'the lamp is carried, to the left of the eye');
  assert.equal(Math.round(light.y), -20 - FLASHLIGHT_OFFSET.back, 'and just behind it');
  assert.ok(Math.abs(light.angle - (90 - FLASHLIGHT_CONVERGE)) < 1e-6 && FLASHLIGHT_CONVERGE > 0 && FLASHLIGHT_CONVERGE < 2,
    `and it points where the player faces, turned in to meet the crosshair, got ${light.angle}`);
  // The player's z is their feet; the view is drawn EYE_HEIGHT above it, and the lamp goes to the
  // eye. A lamp at the feet put the beam out of the player's knees; one more 48 above the eye put it
  // over their head.
  assert.equal(light.z, (state.player.z ?? 0) + EYE_HEIGHT + FLASHLIGHT_OFFSET.up, `the lamp sits just above the eye, got ${light.z}`);
  assert.equal(light.light.height, 0, 'and is carried rather than hung');

  // Looking down aims the beam down: a level beam is the difference between a flashlight and a
  // searchlight bolted to the player's chest.
  state.player.pitch = -Math.PI / 4;
  tick(3);
  const aimed = lamp(state);
  assert.equal(Math.round(aimed.modelTilt?.pitch ?? 0), -45, 'the lamp takes the player\'s pitch');
  const beam = lightDirection(aimed);
  // The player faces 90 degrees here, so "forward" is +z in renderer space.
  assert.ok(beam.y < -.7 && beam.z > .7 && Math.abs(beam.x) < .02, `and points down and forward, got ${JSON.stringify(beam)}`);
  state.player.pitch = 0;
  tick(4);

  // A second press turns it off.
  tick(1, { pressed: new Set(['KeyF']) });
  tick(2);
  assert.equal(state.variables[FLASHLIGHT_VARIABLE], 0);
  assert.equal(lamp(state).light.intensity, 0, 'and the beam costs the renderer nothing');
});

test('the beam is drawn by the dynamic-light budget, and only when it is on', t => {
  const { state, tick } = scene(t);
  const observer = { x: 0, y: 40, z: 0 };
  const candidates = () => {
    const entity = lamp(state);
    const settings = lightSettings(entity.light);
    return [{ id: entity.id, settings, position: lightPosition(entity, 0), direction: lightDirection(entity) }];
  };
  assert.equal(selectLights(candidates(), { observer }).length, 0, 'an off lamp is not even a candidate');
  tick(1, { pressed: new Set(['KeyF']) });
  tick(2);
  const selected = selectLights(candidates(), { observer });
  assert.equal(selected.length, 1, 'a lit lamp is drawn');
  assert.equal(selected[0].settings.cone, 34, 'it is a spot light, not a bulb');
});

test('setLight validates its values instead of handing nonsense to the renderer', () => {
  // Pointing a light action at the player is refused before the game starts.
  const playerTarget = createProject();
  playerTarget.events = [{ id: 'bad', name: 'bad', enabled: true, once: false, condition: { type: 'onStart' }, conditions: [],
    actions: [{ type: 'setLight', entityId: 'player', intensity: 4 }] }];
  assert.throws(() => validateProject(playerTarget), /player stat commands/);

  // An object that is not a light fails when the rule runs, by name.
  const notALight = createProject();
  notALight.map.entities.push({ id: 'crate', name: 'Crate', type: 'decoration', x: 0, y: 0, angle: 0 });
  notALight.events = [{ id: 'bad', name: 'bad', enabled: true, once: false, condition: { type: 'onStart' }, conditions: [],
    actions: [{ type: 'setLight', entityId: 'crate', intensity: 4 }] }];
  validateProject(notALight);
  const notLightState = createRuntime(notALight);
  assert.throws(() => stepRuntime(notALight, notLightState, 1 / 60, new Set(), new Set()), /not a light object/);

  const valid = createProject();
  valid.events = [{ id: 'ok', name: 'ok', enabled: true, once: false, condition: { type: 'onStart' }, conditions: [],
    actions: [{ type: 'setLight', entityId: 'lamp', intensity: 3, color: '#FFEEDD', radius: 500 }] }];
  valid.map.entities.push({ id: 'lamp', name: 'Lamp', type: 'light', x: 0, y: 0, angle: 0,
    light: { color: '#ffffff', intensity: 1, radius: 200 } });
  validateProject(valid);
  const lampState = createRuntime(valid);
  stepRuntime(valid, lampState, 1 / 60, new Set(), new Set());
  const record = lampState.entities.find(entity => entity.id === 'lamp').light;
  assert.equal(record.intensity, 3);
  assert.equal(record.color, '#ffeedd', 'the colour is normalised to the project form');
  assert.equal(record.radius, 500);

  const tooBright = createProject();
  tooBright.events = [{ id: 'hot', name: 'hot', enabled: true, once: false, condition: { type: 'onStart' }, conditions: [],
    actions: [{ type: 'setLight', entityId: 'lamp', intensity: 99 }] }];
  tooBright.map.entities.push({ id: 'lamp', name: 'Lamp', type: 'light', x: 0, y: 0, angle: 0,
    light: { color: '#ffffff', intensity: 1, radius: 200 } });
  // The tool-side bounds reject it at authoring time, before a frame ever runs.
  assert.throws(() => validateProject(tooBright), /between 0 and 10/);
});
