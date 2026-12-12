import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { ZONE_AREA } from '../shared/areas.js';
import { applyTool } from '../server/tools.js';
import { SCRIPT_PATTERNS, applyScriptPattern, patternCatalogue } from '../server/script-patterns.js';

/** A level with a player, one item in front of it and one zone around it, and no inherited rules. */
function fixture() {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  project.map.entities = project.map.entities.filter(entity => entity.type === 'player');
  const player = project.map.entities[0];
  project.map.entities.push({ id: 'item', name: 'Medikit', type: 'pickup', x: player.x, y: player.y, angle: 0 });
  project.map.entities.push({ id: 'lava', name: 'Lava', type: 'zone', x: player.x, y: player.y, angle: 0,
    elevation: 0, area: { ...ZONE_AREA } });
  return project;
}

const apply = (project, pattern, params) => applyTool(project, 'events_pattern_apply', { pattern, params }).project;
const tick = (project, state, count = 3) => {
  for (let index = 0; index < count; index++) stepRuntime(project, state, 1 / 60, new Set());
  return state;
};

test('the pattern catalogue is short and names its parameters', () => {
  const catalogue = patternCatalogue();
  assert.ok(catalogue.length >= 3);
  for (const entry of catalogue) {
    assert.ok(entry.purpose && entry.purpose.length < 140, `${entry.pattern} needs a one-line purpose`);
    assert.ok(entry.params.length > 0, `${entry.pattern} needs parameters`);
  }
  // Every pattern can be applied, and what it writes is a rule the project accepts.
  const params = {
    pickup: { ownerId: 'item', gives: 'health', amount: 25 },
    zone_damage: { zoneId: 'lava', damage: 5 },
    zone_message: { zoneId: 'lava', message: 'Hot!' },
  };
  for (const { pattern } of catalogue) {
    const applied = applyScriptPattern(structuredClone(fixture()), pattern, params[pattern] || {});
    assert.ok(applied.length >= 1, `${pattern} produced no rule`);
  }
});

test('a pickup pattern grants its reward once and takes the item', () => {
  const project = apply(fixture(), 'pickup', { ownerId: 'item', gives: 'health', amount: 25 });
  const state = createRuntime(project);
  state.playerStats.health = 50;
  tick(project, state);
  assert.equal(state.playerStats.health, 75, 'the item heals by the amount the pattern was given');
  assert.equal(state.entities.some(entity => entity.id === 'item'), false, 'and the item is gone');
});

test('a pickup can give ammo and a weapon instead of health', () => {
  for (const [gives, check] of [
    ['shells', state => assert.ok(state.playerStats.shells > 0)],
    ['superShotgun', state => assert.ok(state.inventory.weapons.has('superShotgun'))],
  ]) {
    const project = apply(fixture(), 'pickup', { ownerId: 'item', gives, amount: 8 });
    const state = createRuntime(project);
    tick(project, state);
    check(state);
  }
});

test('a zone damage pattern hurts on its interval, not every frame', () => {
  const project = apply(fixture(), 'zone_damage', { zoneId: 'lava', damage: 5, everySeconds: 1 });
  const state = createRuntime(project);
  state.playerStats.health = 100;
  tick(project, state, 2);
  assert.equal(state.playerStats.health, 95, 'standing in the zone costs one tick straight away');
  tick(project, state, 24);
  assert.equal(state.playerStats.health, 95, 'but not one per frame: a second has not passed yet');
  tick(project, state, 40);
  assert.equal(state.playerStats.health, 90, 'the next second costs the next tick');
});

test('a zone message pattern shows its text when the player enters the zone', () => {
  const project = apply(fixture(), 'zone_message', { zoneId: 'lava', message: 'Hot!' });
  const state = tick(project, createRuntime(project), 2);
  assert.equal(state.message, 'Hot!', 'the player starts inside the zone, so entering fires on the first step');
  // And what it wrote is an ordinary editable rule, which is the promise the pattern makes.
  const created = project.events.filter(event => event.name === 'Lava / message');
  assert.equal(created.length, 1);
  assert.equal(created[0].actions[0].type, 'showMessage');
});

test('patterns refuse what they cannot build, instead of writing a broken rule', () => {
  assert.throws(() => applyScriptPattern(fixture(), 'nope', {}), /Unknown script pattern/);
  assert.throws(() => applyScriptPattern(fixture(), 'pickup', { ownerId: 'missing', gives: 'health' }), /Unknown object/);
  assert.throws(() => applyScriptPattern(fixture(), 'pickup', { ownerId: 'item', gives: 'bananas' }), /can give/);
  assert.throws(() => applyScriptPattern(fixture(), 'zone_damage', { zoneId: 'item' }), /not a zone/);
  assert.throws(() => applyScriptPattern(fixture(), 'zone_message', { zoneId: 'lava', message: ' ' }), /needs a message/);
});

test('the pattern tools are the cheap path and describe themselves in one line each', () => {
  const project = fixture();
  const listed = applyTool(project, 'events_pattern_list', {}).report.patterns;
  assert.deepEqual(listed.map(entry => entry.pattern), SCRIPT_PATTERNS.map(pattern => pattern.id));
  const applied = applyTool(project, 'events_pattern_apply', { pattern: 'pickup', params: { ownerId: 'item', gives: 'armor', amount: 20 } });
  assert.equal(applied.changed, true);
  assert.deepEqual(applied.report.created.length, 1);
  assert.ok(applied.report.rules[0].includes('Medikit'));
});
