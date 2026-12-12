import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime, WAIT_LIMIT } from '../shared/runtime.js';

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

// ---- The rest of the manual's picking set --------------------------------------------------------

test('the Nth pick counts from either end, and a higher pick can keep the ties', () => {
  const project = fixture();
  for (const [id, x, health] of [['e1', 0, 30], ['e2', 100, 10], ['e3', 200, 20]])
    project.map.entities.push({ id, name: id, type: 'enemy', x, y: 0, angle: 0, health });
  project.variables.picked = 0;
  const read = () => [{ type: 'setVariable', variable: 'picked', value: { expr: 'property("enemy", "health")' } }];
  rule(project, 'ev_nth', { type: 'pickNth', objectType: 'enemy', index: { expr: '1' }, from: 'start' }, read());
  assert.equal(run(project).picked, 10, 'zero-based from the start');

  project.variables.picked = 0;
  project.events = [];
  rule(project, 'ev_nth_end', { type: 'pickNth', objectType: 'enemy', index: 1, from: 'end' }, read());
  assert.equal(run(project).picked, 10, 'one from the end is the middle one');

  project.variables.picked = 0;
  project.events = [];
  rule(project, 'ev_high', { type: 'pickExtreme', objectType: 'enemy', property: 'health', order: 'highest', keepTies: 'no' }, read());
  assert.equal(run(project).picked, 30);

  project.variables.picked = 0;
  project.events = [];
  rule(project, 'ev_low', { type: 'pickExtreme', objectType: 'enemy', property: 'health', order: 'lowest', keepTies: 'no' }, read());
  assert.equal(run(project).picked, 10);
});

test('the last created instance is the last one in the level', () => {
  const project = fixture();
  for (const [id, health] of [['e1', 30], ['e2', 10], ['e3', 20]])
    project.map.entities.push({ id, name: id, type: 'enemy', x: 0, y: 0, angle: 0, health });
  project.variables.picked = 0;
  rule(project, 'ev_last', { type: 'pickLastCreated', objectType: 'enemy' }, []);
  project.events[0].actions = [{ type: 'setVariable', variable: 'picked', value: { expr: 'property("enemy", "health")' } }];
  assert.equal(run(project).picked, 20, 'the entity added last is the one picked');
});

test('a point picks the instances whose area contains it, and misses the rest', () => {
  const project = fixture();
  project.map.entities.push({ id: 'box', name: 'Box', type: 'decoration', x: 100, y: 0, angle: 0,
    area: { shape: 'box', width: 64, height: 64, depth: 64, radius: 32 } });
  project.map.entities.push({ id: 'far', name: 'Far', type: 'decoration', x: 300, y: 0, angle: 0 });
  project.variables.hits = 0;
  project.variables.misses = 0;
  rule(project, 'ev_hit', { type: 'pickOverlappingPoint', objectType: 'decoration', x: { expr: '110' }, y: { expr: '5' } },
    [{ type: 'addVariable', variable: 'hits', value: 1 }]);
  rule(project, 'ev_miss', { type: 'pickOverlappingPoint', objectType: 'decoration', x: 250, y: 5 },
    [{ type: 'addVariable', variable: 'misses', value: 1 }]);
  const variables = run(project);
  assert.equal(variables.hits, 1, 'the box at 100 ± 32 contains (110, 5)');
  assert.equal(variables.misses, 0, 'nothing is at 250');
});

test('a per-instance rule can ask to be visited in an order', () => {
  const project = fixture();
  for (const [id, health] of [['e1', 30], ['e2', 10], ['e3', 20]])
    project.map.entities.push({ id, name: id, type: 'enemy', x: 0, y: 0, angle: 0, health });
  project.variables.trace = '';
  rule(project, 'ev_order', { type: 'forEachOrder', property: 'health', order: 'ascending' },
    [{ type: 'setVariable', variable: 'trace', value: { expr: 'global("trace") & str(property("$self", "health")) & ","' } }],
    { forEachType: 'enemy' });
  assert.equal(run(project).trace, '10,20,30,');

  project.variables.trace = '';
  project.events = [];
  rule(project, 'ev_order_down', { type: 'forEachOrder', property: 'health', order: 'descending' },
    [{ type: 'setVariable', variable: 'trace', value: { expr: 'global("trace") & str(property("$self", "health")) & ","' } }],
    { forEachType: 'enemy' });
  assert.equal(run(project).trace, '30,20,10,');
});

// ---- The clock -----------------------------------------------------------------------------

test('the time scale slows the game clock and leaves the wall clock alone', () => {
  const project = fixture();
  project.variables.read = 0;
  const state = createRuntime(project);
  for (let step = 0; step < 10; step++) stepRuntime(project, state, 0.02, new Set());
  assert.equal(state.time.toFixed(2), '0.20');
  assert.equal(state.wallTime.toFixed(2), '0.20');
  state.timeScale = 0.5;
  const game = state.time, wall = state.wallTime;
  for (let step = 0; step < 10; step++) stepRuntime(project, state, 0.02, new Set());
  assert.equal((state.time - game).toFixed(2), '0.10', 'the game clock ran at half speed');
  assert.equal((state.wallTime - wall).toFixed(2), '0.20', 'the wall clock did not');
  state.timeScale = 0;
  const frozen = state.time;
  stepRuntime(project, state, 0.02, new Set());
  assert.equal(state.time, frozen, 'a scale of zero freezes the game');
  assert.ok(state.ticks > 20, 'while the browser keeps ticking');
});

test('the scale action and its expressions agree within one action list', () => {
  const project = fixture();
  project.variables.read = 0;
  rule(project, 'ev_scale', { type: 'always' },
    [{ type: 'setTimeScale', value: { expr: '0.25' } },
      { type: 'setVariable', variable: 'read', value: { expr: 'timescale' } }]);
  const state = createRuntime(project);
  stepRuntime(project, state, 0.02, new Set());
  assert.equal(state.timeScale, 0.25);
  assert.equal(state.variables.read, 0.25, 'a rule that sets the scale can read it in the same list');
});

// ---- Includes --------------------------------------------------------------------------------

test('an include row runs the other sheet where it sits, and only once', () => {
  const project = fixture();
  for (const sheet of project.eventSheets) sheet.phase = 'afterPhysics';
  const [first, second] = project.eventSheets.map(sheet => sheet.id);
  project.variables.first = 0;
  project.variables.second = 0;
  rule(project, 'ev_first', { type: 'always' }, [{ type: 'addVariable', variable: 'first', value: 1 }]);
  project.events[0].sheetId = first;
  rule(project, 'ev_include', { type: 'always' }, [], { includes: second });
  project.events[1].sheetId = first;
  rule(project, 'ev_second', { type: 'always' }, [{ type: 'addVariable', variable: 'second', value: 1 }]);
  project.events[2].sheetId = second;
  const variables = run(project);
  assert.equal(variables.first, 1);
  assert.equal(variables.second, 1, 'the included sheet runs once, not in its own place as well');
});

test('includes may revisit a sheet through two paths but never through a cycle', () => {
  const project = fixture();
  // Included sheets have to share a phase: an include runs inside the including sheet's pass.
  for (const sheet of project.eventSheets) sheet.phase = 'afterPhysics';
  const [a, b, c] = project.eventSheets.map(sheet => sheet.id);
  const include = (id, sheetId, target) => {
    const event = { id, name: 'Include', sheetId, includes: target, enabled: true, once: false,
      condition: { type: 'always' }, conditions: [], actions: [] };
    project.events.push(event);
    return event;
  };
  project.variables.shared = 0;
  include('ev_a_b', a, b);
  include('ev_a_c', a, c);
  include('ev_b_shared', b, a === b ? c : c);
  rule(project, 'ev_shared', { type: 'always' }, [{ type: 'addVariable', variable: 'shared', value: 1 }]);
  project.events.at(-1).sheetId = c;
  // Two paths into `c` from `a` (directly and through `b`) mean its rule runs twice.
  assert.equal(run(project).shared, 2);

  include('ev_c_a', c, b);
  assert.throws(() => validateProject(project), /cycle/);
});

// ---- Wait --------------------------------------------------------------------------------------

test('a wait holds the rest of the action list and then continues it', () => {
  const project = fixture();
  project.variables.step = 0;
  rule(project, 'ev_wait', { type: 'onStart' },
    [{ type: 'setVariable', variable: 'step', value: 1 }, { type: 'wait', seconds: 0.5 },
      { type: 'setVariable', variable: 'step', value: 2 }]);
  validateProject(project);
  const state = createRuntime(project);
  const seen = [];
  for (let frame = 0; frame < 40; frame++) { stepRuntime(project, state, 0.02, new Set()); seen.push(state.variables.step); }
  assert.equal(seen[0], 1, 'the action before the wait ran at once');
  assert.equal(seen[20], 1, 'and the one after it had not run half a second later');
  assert.equal(seen.at(-1), 2, 'but it did run once the wait was up');
});

test('a wait resumes with the picks the rule had', () => {
  const project = fixture();
  for (let index = 0; index < 2; index++) {
    project.map.entities.push({ id: `enemy_${index}`, name: `Enemy ${index}`, type: 'enemy',
      x: index * 100, y: 0, angle: 0, health: 20, elevation: 0, variables: { score: 0 } });
  }
  rule(project, 'ev_pick_wait', { type: 'pickNth', objectType: 'enemy', index: 0, from: 'start' },
    [{ type: 'wait', seconds: 0.1 }, { type: 'addPickedVariable', objectType: 'enemy', variable: 'score', value: 1 }],
    { once: true });
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < 20; frame++) stepRuntime(project, state, 1 / 60, new Set());
  const scores = state.entities.filter(entity => entity.type === 'enemy').map(entity => entity.variables.score);
  assert.deepEqual(scores, [1, 0], 'only the instance picked before the wait was still picked after it');
});

test('a wait for a signal parks the rest of the list until that signal arrives', () => {
  const project = fixture();
  project.variables.step = 0;
  project.map.entities.push({ id: 'lever', name: 'Lever', type: 'light', x: 0, y: 0, angle: 0, signals: ['pulled'] });
  rule(project, 'ev_signal', { type: 'always' },
    [{ type: 'setVariable', variable: 'step', value: 1 }, { type: 'waitForSignal', signal: 'pulled' },
      { type: 'setVariable', variable: 'step', value: 2 }], { once: true });
  rule(project, 'ev_pull', { type: 'timeCompare', operator: '>', seconds: .4 },
    [{ type: 'emitSignal', entityId: 'lever', signal: 'pulled', value: '' }], { once: true });
  validateProject(project);
  const state = createRuntime(project);
  const trace = [];
  for (let frame = 0; frame < 50; frame++) { stepRuntime(project, state, .02, new Set()); trace.push(state.variables.step); }
  assert.equal(trace[10], 1, 'the list is parked for as long as the signal has not come');
  assert.equal(trace[30], 2, 'and continues once it has');
  assert.equal(state.waits.length, 0, 'nothing is left parked');
});

test('a wait for a signal only resumes on a signal; an unrelated one does not wake it', () => {
  const project = fixture();
  project.variables.step = 0;
  project.map.entities.push({ id: 'lever', name: 'Lever', type: 'light', x: 0, y: 0, angle: 0, signals: ['pulled', 'pushed'] });
  rule(project, 'ev_signal', { type: 'always' },
    [{ type: 'waitForSignal', signal: 'pulled' }, { type: 'setVariable', variable: 'step', value: 1 }], { once: true });
  rule(project, 'ev_push', { type: 'timeCompare', operator: '>', seconds: .2 },
    [{ type: 'emitSignal', entityId: 'lever', signal: 'pushed', value: '' }], { once: true });
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < 30; frame++) stepRuntime(project, state, .02, new Set());
  assert.equal(state.variables.step, 0, 'the other signal left it waiting');
  rule(project, 'ev_pull', { type: 'timeCompare', operator: '>', seconds: .5 },
    [{ type: 'emitSignal', entityId: 'lever', signal: 'pulled', value: '' }], { once: true });
  validateProject(project);
  for (let frame = 0; frame < 30; frame++) stepRuntime(project, state, .02, new Set());
  assert.equal(state.variables.step, 1, 'and the one it names released it');
});

// ---- Trigger once while true -------------------------------------------------------------------

test('trigger once runs the rule on the frame its other conditions become true, and not again', () => {
  const project = fixture();
  project.variables.count = 0;
  project.variables.lit = 0;
  rule(project, 'ev_once', { type: 'variableCompare', variable: 'count', operator: '>', value: 2 },
    [{ type: 'addVariable', variable: 'lit', value: 1 }], { conditions: [{ type: 'triggerOnce' }] });
  rule(project, 'ev_tick', { type: 'always' }, [{ type: 'addVariable', variable: 'count', value: 1 }]);
  validateProject(project);
  const state = createRuntime(project);
  const trace = [];
  for (let frame = 0; frame < 12; frame++) { stepRuntime(project, state, .02, new Set()); trace.push(state.variables.lit); }
  assert.equal(trace.at(-1), 1, 'one firing while the condition held');
  assert.equal(trace.indexOf(1), 3, 'and it fired on the frame the condition first held');
});

test('trigger once fires again when the conditions stop being true and start again', () => {
  const project = fixture();
  project.variables.open = 0;
  project.variables.lit = 0;
  rule(project, 'ev_once', { type: 'variableCompare', variable: 'open', operator: '>', value: 0 },
    [{ type: 'addVariable', variable: 'lit', value: 1 }], { conditions: [{ type: 'triggerOnce' }] });
  validateProject(project);
  const state = createRuntime(project);
  const frames = (count, open) => {
    state.variables.open = open;
    for (let frame = 0; frame < count; frame++) stepRuntime(project, state, .02, new Set());
  };
  frames(2, 1);
  frames(3, 1);
  assert.equal(state.variables.lit, 1, 'held true, fired once');
  frames(1, 0);
  frames(2, 1);
  assert.equal(state.variables.lit, 2, 'closed and opened again, so it fired again');
});

// ---- Guards the hunt added ---------------------------------------------------------------------

test('a wait in a rule that runs every frame is stopped at the pending-list cap', () => {
  const project = fixture();
  project.variables.late = 0;
  // The wait has to have something left to hold, or there is no parked list at all.
  rule(project, 'ev_every_frame', { type: 'always' },
    [{ type: 'wait', seconds: 3600 }, { type: 'addVariable', variable: 'late', value: 1 }]);
  validateProject(project);
  const state = createRuntime(project);
  let thrown = null;
  for (let frame = 0; frame < WAIT_LIMIT + 10; frame++) {
    try { stepRuntime(project, state, 1 / 60, new Set()); } catch (error) { thrown = error.message; break; }
  }
  assert.ok(thrown, 'the runaway rule is reported instead of growing the state for the session');
  assert.match(thrown, /ev_every_frame"? has 1024 waits pending/);
  assert.match(thrown, /put it behind a trigger or in a loop/);
});

test('a trigger-once latch is dropped with the instance it belonged to', () => {
  const project = fixture();
  project.map.entities.push({ id: 'spawned_a', name: 'A', type: 'enemy', x: 0, y: 0, angle: 0, health: 20,
    elevation: 0, variables: {} });
  project.events.push({ id: 'ev_each', name: 'each', sheetId: sheet(project), enabled: true, once: false,
    condition: { type: 'always' }, conditions: [{ type: 'triggerOnce' }], forEachType: 'enemy', actions: [] });
  rule(project, 'ev_kill', { type: 'timeCompare', operator: '>', seconds: .05 }, [{ type: 'removePicked', objectType: 'enemy' }],
    { once: true, conditions: [{ type: 'pickAll', objectType: 'enemy' }] });
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < 20; frame++) stepRuntime(project, state, 1 / 60, new Set());
  assert.equal(state.entities.some(entity => entity.id === 'spawned_a'), false, 'the instance is gone');
  assert.equal([...(state.onceLatch || [])].some(key => key.endsWith(':spawned_a')), false,
    'and its latch went with it rather than staying for the session');
});

// ---- Boundaries the hunt found unguarded --------------------------------------------------------

test('a loop that asks for more iterations than a frame allows says so instead of running fewer', () => {
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_many', { type: 'repeat', count: 5000 }, [add(1)]);
  assert.throws(() => validateProject(project), /A rule may run at most 1000 iterations in a frame; this loop asks for 5000/);

  // A count computed at run time is reported there, with the rule that did it.
  project.events = [];
  project.variables.runs = 5000;
  rule(project, 'ev_computed', { type: 'repeat', count: { expr: 'global("runs")' } }, [add(1)]);
  validateProject(project);
  const state = createRuntime(project);
  assert.throws(() => stepRuntime(project, state, 1 / 60, new Set()), /ev_computed" repeats 5000 times/);
});

test('a for loop that steps by zero is refused rather than walking one at a time', () => {
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_step', { type: 'forLoop', name: 'i', from: 1, to: 10, step: 0 }, [add(1)]);
  assert.throws(() => validateProject(project), /step cannot be zero/);
  project.events[0].condition.step = { expr: 'global("zero")' };
  project.variables.zero = 0;
  validateProject(project);
  const state = createRuntime(project);
  assert.throws(() => stepRuntime(project, state, 1 / 60, new Set()), /a for loop cannot step by zero/);
});

test('a wait cannot be given a negative number of seconds', () => {
  const project = fixture();
  rule(project, 'ev_wait', { type: 'always' }, [{ type: 'wait', seconds: -5 }]);
  assert.throws(() => validateProject(project), /seconds must be between 0 and 3600/);
});

// ---- An include row is a pointer, and validation must not accept what it ignores ----------------

test('an include row has no conditions or actions of its own, and validation says so', () => {
  const project = fixture();
  project.variables.total = 0;
  project.eventSheets.push({ id: 'shared', name: 'Shared', section: 'game', phase: 'beforePhysics', enabled: true });
  project.events.push({ id: 'body', name: 'body', sheetId: 'shared', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'addVariable', variable: 'total', value: 1 }] });
  const row = { id: 'inc', name: 'include', sheetId: sheet(project), enabled: true, once: false,
    includes: 'shared', condition: { type: 'always' }, conditions: [], actions: [] };
  project.events.push(row);
  validateProject(project);
  assert.equal(run(project, 2).total, 2, 'the row itself is accepted in the shape the editor writes');

  row.conditions = [{ type: 'variableCompare', variable: 'total', operator: '>', value: 100 }];
  assert.throws(() => validateProject(project), /An include row has no conditions of its own/);
  row.conditions = [];
  row.condition = { type: 'always', inverted: true };
  assert.throws(() => validateProject(project), /An include row has no conditions of its own/);
  row.condition = { type: 'always' };
  row.actions = [{ type: 'addVariable', variable: 'total', value: 1 }];
  assert.throws(() => validateProject(project), /An include row has no actions of its own/);
});

test('a disabled include row includes nothing, and a Once row includes the sheet once', () => {
  const project = fixture();
  project.variables.total = 0;
  project.eventSheets.push({ id: 'shared', name: 'Shared', section: 'game', phase: 'beforePhysics', enabled: true });
  project.events.push({ id: 'body', name: 'body', sheetId: 'shared', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'addVariable', variable: 'total', value: 1 }] });
  const row = { id: 'inc', name: 'include', sheetId: sheet(project), enabled: false, once: false,
    includes: 'shared', condition: { type: 'always' }, conditions: [], actions: [] };
  project.events.push(row);
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < 3; frame++) stepRuntime(project, state, 1 / 60, new Set());
  assert.equal(state.variables.total, 0, 'a disabled row is not a rule that still runs');

  row.enabled = true;
  row.once = true;
  const onceState = createRuntime(project);
  for (let frame = 0; frame < 3; frame++) stepRuntime(project, onceState, 1 / 60, new Set());
  assert.equal(onceState.variables.total, 1, 'and Once means the sheet runs there once');
});

test('stop loop outside a loop stops nothing, and never reaches the loop after it', () => {
  // The flag the action sets has no frame of its own: nothing outside a loop clears it, so one
  // stray `stop loop` used to end every loop that came after it — in this frame and in each later
  // one — while the rule that asked for the stop silently did nothing.
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_stray', { type: 'always' }, [{ type: 'stopLoop', name: '' }]);
  rule(project, 'ev_loop', { type: 'repeat', count: 5 }, [add(1)]);
  validateProject(project);
  const state = createRuntime(project);
  for (let frame = 0; frame < 3; frame++) stepRuntime(project, state, 1 / 60, new Set());
  assert.equal(state.variables.total, 15, 'five iterations, three frames');
  assert.equal(state.frame.loopStop, undefined, 'and nothing left set for the next frame');
});

test('a stop that names a loop which is not running leaves the innermost alone', () => {
  const project = fixture();
  project.variables.total = 0;
  rule(project, 'ev_stray', { type: 'always' }, [{ type: 'stopLoop', name: 'outer' }]);
  rule(project, 'ev_inner', { type: 'forLoop', name: 'i', from: 1, to: 4, step: 1 }, [add(1)]);
  assert.equal(run(project, 2).total, 8, 'the for loop still walks its four values in each frame');
});
