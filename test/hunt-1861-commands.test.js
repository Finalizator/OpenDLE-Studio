import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createPath, createPathPoint } from '../shared/paths.js';
import { addRamp } from '../shared/ramp.js';
import { importActors } from '../shared/actors.js';
import { applyTool } from '../server/tools.js';

const route = () => createPath({ id: 'spine', name: 'Surf path', mode: 'smooth',
  points: [[-240, -180, 96], [240, -180, 128], [240, 180, 80], [-240, 180, 96]].map(([x, y, z], index) =>
    createPathPoint({ id: `p${index}`, x, y, z })) });

test('ramp_generate editing a ramp on its own path keeps where the author put it', () => {
  // The inspector changes a path ramp's angle with normalizeRamp: "object position,
  // height and angle offset the whole mesh". The MCP update always rebound the ramp,
  // which snaps it back onto the path's first waypoint and wipes those offsets.
  const project = createProject(), path = route();
  project.paths = [path];
  const ramp = addRamp(project, { pathId: path.id, length: 24, slope: 50 });
  ramp.x += 100; ramp.y -= 40; ramp.elevation += 24;
  validateProject(project);
  const result = applyTool(project, 'ramp_generate', { id: ramp.id, pathId: path.id, slope: 30 });
  const edited = result.project.map.entities.find(entity => entity.id === ramp.id);
  assert.equal(edited.ramp.slope, 30);
  assert.deepEqual([edited.x, edited.y, edited.elevation], [ramp.x, ramp.y, ramp.elevation]);
});

test('weapons_translate reports the weapons that keep their DECORATE states', () => {
  // The tool promises an untranslatable weapon "is reported rather than dropped"; the
  // skipped list was written onto the parsed arguments and never returned, so an MCP
  // or AI caller could not tell a full translation from a partial one.
  let project = applyTool(createProject(), 'engine_install_starter', {}).project;
  const { actors } = importActors({ sources: [{ name: 'mod.zs', text: `
class Pistol : Pistol
{
  States {
    Ready: PISG A 1 A_WeaponReady;
    Loop;
    Fire: PISG A 2 A_FirePistol;
    PISG A 2 A_FireShotgun;
    PISG A 0 A_ReFire;
    Goto Ready;
  }
}
` }], warnings: [] });
  project.actors = actors;
  // The override declares only states, so restore the weapon flag the base class had.
  actors.find(actor => actor.name === 'Pistol').flags = { WEAPON: true };
  validateProject(project);
  const result = applyTool(project, 'weapons_translate', {});
  assert.equal(result.changed, true);
  assert.ok(result.report, 'the translation result must come back to the caller');
  assert.ok(result.report.skipped.some(item => item.name === 'Pistol' && item.reasons.length));
});

test('map_add_entity places a light object that actually emits light', () => {
  // The renderer only lights an entity that carries `light`, and this tool has no light
  // fields. The editor's own "add light" gives the object its defaults, so an MCP-placed
  // light used to be an invisible lamp.
  const result = applyTool(createProject(), 'map_add_entity', { type: 'light', name: 'Lamp', x: 5, y: 5 });
  const lamp = result.project.map.entities.at(-1);
  assert.equal(lamp.type, 'light');
  assert.deepEqual(lamp.light, { color: '#ffbd72', intensity: 1, radius: 192 });
});

test('actor_update can set sounds on a valid actor table entry without a sounds record', () => {
  // An actor table entry may leave `sounds` out (validateProject accepts it), and then
  // Object.assign onto the missing record threw a TypeError instead of editing.
  const { actors } = importActors({ sources: [{ name: 'mod.zs', text: 'class TestGuy : Zombieman { Default { Health 20 } }' }], warnings: [] });
  const project = createProject();
  project.assets = [];
  project.actors = actors;
  const actor = project.actors.find(candidate => candidate.name === 'TestGuy');
  delete actor.sounds;
  validateProject(project);
  const result = applyTool(project, 'actor_update', { name: 'TestGuy', sounds: { see: 'gib' } });
  assert.equal(result.project.actors.find(candidate => candidate.name === 'TestGuy').sounds.see, 'gib');
});
