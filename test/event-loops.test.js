import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';

/**
 * Loops are Construct's, not a new idea: a rule whose first condition is a loop repeats itself —
 * its conditions, its actions and its sub-events — once per iteration, and `LoopIndex()` says
 * which iteration is running. `Else` is the other half of that model: a rule that runs when the
 * rule above it in the same chain did not.
 */

function fixture() {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  return project;
}
const sheet = project => project.eventSheets[0].id;
const rule = (project, id, condition, actions, extra = {}) => {
  const event = { id, name: id, sheetId: sheet(project), enabled: true, once: false, condition, actions, ...extra };
  project.events.push(event);
  return event;
};
const run = (project, frames = 1) => {
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < frames; frame++) stepRuntime(project, state, 1 / 60, new Set());
  return state.variables;
};
const add = value => ({ type: 'addVariable', variable: 'total', value });

test('repeat runs the rule its number of times, with the counter starting at zero', () => {
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_repeat', { type: 'repeat', count: 5 }, [{ type: 'addVariable', variable: 'total', value: { expr: 'LoopIndex()' } }]);
  assert.equal(run(project).total, 10, '0 + 1 + 2 + 3 + 4');
});

test('a for loop walks its counter, upwards or downwards, and LoopIndex(name) reads it', () => {
  const up = fixture();
  up.variables.total = 0;
  rule(up, 'ev_for_up', { type: 'forLoop', name: 'i', from: 1, to: 4, step: 1 },
    [{ type: 'addVariable', variable: 'total', value: { expr: 'LoopIndex("i")' } }]);
  assert.equal(run(up).total, 10, '1 + 2 + 3 + 4');

  const down = fixture();
  down.variables.total = 0;
  rule(down, 'ev_for_down', { type: 'forLoop', name: 'i', from: 10, to: 2, step: -2 }, [add(1)]);
  assert.equal(run(down).total, 5, '10, 8, 6, 4 and 2');
});

test('a while loop re-tests the rule and stops when a condition or stopLoop says so', () => {
  const bounded = fixture();
  bounded.variables.total = 0;
  rule(bounded, 'ev_while', { type: 'repeatWhile' },
    [{ type: 'addVariable', variable: 'total', value: 1 }],
    { conditions: [{ type: 'expressionCompare', left: { expr: 'global("total")' }, operator: '<', right: 4 }] });
  assert.equal(run(bounded).total, 4, 'the condition is asked again on every iteration');

  const stopped = fixture();
  stopped.variables.total = 0;
  rule(stopped, 'ev_stop', { type: 'repeatWhile' },
    [{ type: 'addVariable', variable: 'total', value: 1 }, { type: 'stopLoop', name: '' }]);
  assert.equal(run(stopped).total, 1, 'stopLoop ends the loop after the first pass');
});

test('a named stopLoop ends that loop and leaves the other one running', () => {
  const project = fixture();
  project.variables.total = 0;
  project.variables.inner = 0;
  rule(project, 'ev_outer_loop', { type: 'forLoop', name: 'outer', from: 0, to: 2, step: 1 }, [add(1)]);
  rule(project, 'ev_inner_loop', { type: 'forLoop', name: 'inner', from: 0, to: 9, step: 1 },
    [{ type: 'addVariable', variable: 'inner', value: 1 }, { type: 'stopLoop', name: 'inner' }],
    { parentId: 'ev_outer_loop' });
  const variables = run(project);
  assert.equal(variables.total, 3, 'the outer loop still ran three times');
  assert.equal(variables.inner, 3, 'and the inner one once per outer iteration');
});

test('sub-events run inside every iteration of their parent', () => {
  const project = fixture();
  project.variables.outer = 0;
  project.variables.inner = 0;
  rule(project, 'ev_outer', { type: 'repeat', count: 3 }, [{ type: 'addVariable', variable: 'outer', value: 1 }]);
  rule(project, 'ev_inner', { type: 'repeat', count: 2 }, [{ type: 'addVariable', variable: 'inner', value: 1 }],
    { parentId: 'ev_outer' });
  const variables = run(project);
  assert.equal(variables.outer, 3);
  assert.equal(variables.inner, 6, 'twice per outer iteration');
});

test('a loop still runs when its rule is marked once', () => {
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_once', { type: 'repeat', count: 4 }, [add(1)], { once: true });
  assert.equal(run(project, 3).total, 4, 'one execution of four iterations, not four frames of one');
});

test('a loop with no iterations does nothing at all', () => {
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_zero', { type: 'repeat', count: 0 }, [add(1)]);
  const backwards = rule(project, 'ev_backwards', { type: 'forLoop', name: 'i', from: 5, to: 1, step: 1 }, [add(1)]);
  assert.equal(run(project).total, 0, 'a count of zero and a backwards range run nothing');
  assert.ok(backwards);
});

test('else runs when the rule above it did not, and not otherwise', () => {
  const miss = fixture();
  miss.variables.ifRan = 0;
  miss.variables.elseRan = 0;
  rule(miss, 'ev_if_false', { type: 'expressionCompare', left: 1, operator: '=', right: 2 },
    [{ type: 'addVariable', variable: 'ifRan', value: 1 }]);
  rule(miss, 'ev_else', { type: 'elseEvent' }, [{ type: 'addVariable', variable: 'elseRan', value: 1 }]);
  const variables = run(miss);
  assert.equal(variables.ifRan, 0);
  assert.equal(variables.elseRan, 1);

  const hit = fixture();
  hit.variables.ifRan = 0;
  hit.variables.elseRan = 0;
  rule(hit, 'ev_if_true', { type: 'always' }, [{ type: 'addVariable', variable: 'ifRan', value: 1 }]);
  rule(hit, 'ev_else', { type: 'elseEvent' }, [{ type: 'addVariable', variable: 'elseRan', value: 1 }]);
  const other = run(hit);
  assert.equal(other.ifRan, 1);
  assert.equal(other.elseRan, 0);
});

test('an else chain follows the branch above it, conditions included', () => {
  const project = fixture();
  project.variables.low = 0;
  project.variables.mid = 0;
  project.variables.high = 0;
  project.variables.score = 55;
  const compare = (operator, right) => ({ type: 'expressionCompare', left: { expr: 'global("score")' }, operator, right });
  rule(project, 'ev_low', compare('<', 10), [{ type: 'addVariable', variable: 'low', value: 1 }]);
  rule(project, 'ev_mid', { type: 'elseEvent' }, [{ type: 'addVariable', variable: 'mid', value: 1 }],
    { conditions: [compare('<', 50)] });
  rule(project, 'ev_high', { type: 'elseEvent' }, [{ type: 'addVariable', variable: 'high', value: 1 }]);
  const variables = run(project);
  assert.deepEqual([variables.low, variables.mid, variables.high], [0, 0, 1],
    'low fails, the middle branch fails its own condition, so the last else runs');
});

test('else in a sub-event position follows its sibling, and the first sibling never runs it', () => {
  const project = fixture();
  project.variables.total = 0;
  project.variables.elseRan = 0;
  rule(project, 'ev_parent', { type: 'always' }, []);
  rule(project, 'ev_child_first', { type: 'elseEvent' }, [{ type: 'addVariable', variable: 'elseRan', value: 1 }],
    { parentId: 'ev_parent' });
  const variables = run(project);
  assert.equal(variables.elseRan, 0, 'there is no rule above it to be the else of');
});
