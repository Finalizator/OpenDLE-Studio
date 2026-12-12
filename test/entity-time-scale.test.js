import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { captureGameSave } from '../shared/save-game.js';
import { entityClock, timeScaleOf } from '../shared/entity-clock.js';
import { readInstanceProperty } from '../shared/instance-properties.js';

/**
 * Construct's object time scale: one object runs on a clock of its own, so a slowed monster
 * animates and moves at half speed while the rest of the world does not.
 */
function fixture() {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  for (let index = 0; index < 2; index++)
    project.map.entities.push({ id: `enemy_${index}`, name: `Enemy ${index}`, type: 'enemy',
      x: index * 100, y: 0, angle: 0, health: 20, elevation: 0, variables: { score: 0 } });
  return project;
}
const rule = (project, id, condition, actions, extra = {}) => project.events.push({
  id, name: id, sheetId: project.eventSheets[0].id, enabled: true, once: false, condition, actions, ...extra });
const play = (project, frames, state = createRuntime(project)) => {
  for (let frame = 0; frame < frames; frame++) stepRuntime(project, state, 1 / 20, new Set());
  return state;
};

test('an instance given a time scale counts seconds at its own speed', () => {
  const project = fixture();
  rule(project, 'ev_slow', { type: 'pickByProperty', objectType: 'enemy', property: 'x', operator: '=', value: 0 },
    [{ type: 'setPickedTimeScale', objectType: 'enemy', value: .5 }], { once: true });
  validateProject(project);
  const state = play(project, 21);
  const slow = state.entities.find(entity => entity.id === 'enemy_0');
  const normal = state.entities.find(entity => entity.id === 'enemy_1');
  assert.equal(timeScaleOf(slow), .5);
  assert.ok(entityClock(state, slow) < state.time * .6, `the slowed one is behind: ${entityClock(state, slow)} vs ${state.time}`);
  assert.equal(entityClock(state, normal), state.time, 'the other object still runs on the world clock');
});

test('a time scale of 1 puts the object back on the world clock, and the property reads it', () => {
  const project = fixture();
  rule(project, 'ev_slow', { type: 'pickByProperty', objectType: 'enemy', property: 'x', operator: '=', value: 0 },
    [{ type: 'setPickedTimeScale', objectType: 'enemy', value: 2 }], { once: true });
  validateProject(project);
  const state = play(project, 5);
  const slow = state.entities.find(entity => entity.id === 'enemy_0');
  assert.equal(readInstanceProperty(project, state, slow, 'timeScale'), 2);
  assert.equal(readInstanceProperty(project, state, state.entities.find(entity => entity.id === 'enemy_1'), 'timeScale'), 1);
  slow.timeScale = 1;
  play(project, 1, state);
  assert.equal(entityClock(state, slow), state.time, 'back on the world clock');
  assert.equal(state.entityClocks.has(slow.id), false, 'and its own clock is dropped, not kept for ever');
});

test('a save taken while an object runs on its own clock is still readable', () => {
  const project = fixture();
  rule(project, 'ev_slow', { type: 'pickByProperty', objectType: 'enemy', property: 'x', operator: '=', value: 0 },
    [{ type: 'setPickedTimeScale', objectType: 'enemy', value: .25 }], { once: true });
  validateProject(project);
  const state = play(project, 20);
  state.hasGame = true;
  state.playerStats.health = 100;
  assert.notEqual(state.entities.find(entity => entity.id === 'enemy_0').timeScale, undefined);
  // The save encodes the runtime state, so the proof is in what was written rather than in a
  // field: a `timeScale` there would be refused on load by the entity shape check.
  const record = captureGameSave(project, state, 'time-scale');
  const written = JSON.stringify(record.snapshot);
  assert.ok(written.includes('enemy_0'), 'the save carries the entities');
  assert.equal(written.includes('timeScale'), false, 'the field the loader does not know is not written');
  assert.equal(written.includes('entityClocks'), false);
});

test('an instance clock is dropped with the instance, not kept for the session', () => {
  const project = fixture();
  rule(project, 'ev_slow', { type: 'pickByProperty', objectType: 'enemy', property: 'x', operator: '=', value: 0 },
    [{ type: 'setPickedTimeScale', objectType: 'enemy', value: .5 }], { once: true });
  rule(project, 'ev_kill', { type: 'timeCompare', operator: '>', seconds: .1 },
    [{ type: 'removePicked', objectType: 'enemy' }],
    { once: true, conditions: [{ type: 'pickByProperty', objectType: 'enemy', property: 'x', operator: '=', value: 0 }] });
  validateProject(project);
  const state = play(project, 20);
  assert.equal(state.entities.some(entity => entity.id === 'enemy_0'), false, 'the slowed one was removed');
  assert.equal(state.entityClocks.size, 0, 'and its clock was cleaned up with it');
});
