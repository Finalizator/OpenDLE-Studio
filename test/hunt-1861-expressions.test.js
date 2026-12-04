// Baseline 1861 surface bugs in the expression and instance-property readers.
//
// Each test states the contract it holds the code to; the comment says what the code did before.
// Everything runs through the real public path: `validateProject` approves the project, and the
// rule is played with `stepRuntime` - no private helper is handed input normal play cannot reach.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { setArray, setArrayCell } from '../shared/arrays.js';

const expr = source => ({ expr: source });
const tick = (project, state = createRuntime(project)) => {
  stepRuntime(project, state, 1 / 60, new Set());
  return state;
};

function enemyFixture(variables = { score: 0 }) {
  const project = createProject();
  project.events = [];
  project.variables = { result: 0, ...variables };
  project.map.entities = project.map.entities.filter(entity => entity.type === 'player');
  project.map.entities.push({ id: 'guard', name: 'Guard', type: 'enemy', x: 100, y: 0, angle: 0, health: 20,
    variables: { score: 1 } });
  return project;
}

// A missile is not a map entity: it lives in `state.projectiles`, and `for each projectile` makes
// it the rule's `$self` exactly as a for-each enemy rule does. The runtime resolves `$self` for
// commands through the projectile list, so an expression naming `$self` has to answer the missile
// too. Before: `validateProject` accepted the rule and the first frame the missile existed threw
// "Expression references unknown object/context: $self", which stops the preview.
test('hunt1861 expressions 01: a missile rule reads the missile as $self', () => {
  const project = enemyFixture({ shotX: 0, shotId: '' });
  // A known launch point: a projectile fired with no spawn offset starts at the player.
  Object.assign(project.map.entities.find(entity => entity.type === 'player'), { x: 40, y: 0, angle: 0 });
  project.events = [
    { id: 'fire', enabled: true, once: true, condition: { type: 'always' },
      actions: [{ type: 'launchProjectile', speed: 700, damage: 20, diceSides: 8, radius: 128, color: '#ff8833' }] },
    { id: 'missile', enabled: true, once: false, forEachType: 'projectile', condition: { type: 'always' },
      actions: [
        { type: 'setVariable', variable: 'shotX', value: expr('property("$self", "x")') },
        { type: 'setVariable', variable: 'shotId', value: expr('property("$self", "id")') },
      ] },
  ];
  validateProject(project);
  const state = tick(project);
  assert.equal(state.projectiles.length, 1, 'the rule fired the missile');
  assert.equal(state.variables.shotX, 40, 'the expression answered the missile it was running for');
  assert.notEqual(state.projectiles[0].x, 40, 'and the missile has flown since that read');
  assert.equal(state.variables.shotId, String(state.projectiles[0].id), 'its id is text, as the property declares');
});

// "Remaining actions in the current rule are allowed to finish after its owner is removed"
// (BUGHUNT.MD), and a destroyed instance reads as gone: `count` of a destroyed authored instance
// answers zero, so a property read of the destroyed `$self` answers zero instead of aborting the
// whole preview. Before: the read threw "unknown object/context" and `stepRuntime` failed, so the
// actions after the removal never ran either.
test('hunt1861 expressions 02: actions after destroying this object still finish', () => {
  const project = enemyFixture({ read: -1, later: 0 });
  project.events = [{ id: 'suicide', enabled: true, once: true, forEachType: 'enemy', condition: { type: 'always' },
    actions: [
      { type: 'removeEntity', entityId: '$self' },
      { type: 'setVariable', variable: 'read', value: expr('property("$self", "x")') },
      { type: 'addVariable', variable: 'later', value: 1 },
    ] }];
  validateProject(project);
  const state = tick(project);
  assert.equal(state.entities.filter(entity => entity.type === 'enemy').length, 0, 'the object was destroyed');
  assert.equal(state.variables.read, 0, 'the destroyed instance answers nothing');
  assert.equal(state.variables.later, 1, 'the rest of the rule still ran');
});

// `shared/arrays.js` refuses a non-numeric row/column so a misspelled variable is reported instead
// of quietly reading the first cell. The expression wrapper turned the value back into row 0 with
// `Number(value) || 0`, so a rule reading a grid with a text index (or a boolean, or nothing at all)
// still answered cell (0, 0). Before: this rule set the result to the grid's corner instead of
// reporting the index.
test('hunt1861 expressions 03: an array read with a text index is refused, not read as row zero', () => {
  const project = enemyFixture({ label: 'abc', result: -1 });
  setArray(project, 'grid', { rows: 2, columns: 2 });
  setArrayCell(project, 'grid', 0, 0, 5);
  setArrayCell(project, 'grid', 1, 0, 7);
  project.events = [{ id: 'grid_read', enabled: true, once: true, condition: { type: 'always' },
    actions: [{ type: 'setVariable', variable: 'result', value: expr('array("grid", global("label"), 0)') }] }];
  validateProject(project);
  const state = createRuntime(project);
  assert.throws(() => tick(project, state), /needs a numeric row/);
  assert.equal(state.variables.result, -1, 'no silent fallback cell was written');
});

// A computed index is still legal: only the grid's name is a literal, the row and column are values
// the rule computes. Authoring has no value for them, so validation skips the cell read instead of
// turning it into row 0 and refusing (or accepting) a cell the rule never names.
test('hunt1861 expressions 04: a computed array index still validates and reads its cell', () => {
  const project = enemyFixture({ row: 1, result: -1 });
  setArray(project, 'grid', { rows: 2, columns: 2 });
  setArrayCell(project, 'grid', 0, 0, 5);
  setArrayCell(project, 'grid', 1, 0, 7);
  project.events = [{ id: 'grid_walk', enabled: true, once: true, condition: { type: 'always' },
    actions: [{ type: 'setVariable', variable: 'result', value: expr('array("grid", global("row"), 0)') }] }];
  validateProject(project);
  assert.equal(tick(project).variables.result, 7);
});
