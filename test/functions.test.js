import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { applyTool } from '../server/tools.js';

/**
 * Functions are the manual's "On function" blocks: a set of rules that runs only when a
 * `callFunction` action calls it, with the arguments readable through `parameter("name")` and
 * whatever `setReturnValue` wrote handed back to a variable the caller names.
 */
function fixture() {
  const project = installEngineScripts(createProject(), { includeHUD: false });
  project.events = [];
  project.variables.side = 0;
  project.variables.result = 0;
  return project;
}
const body = (project, actions) => project.events.push({
  id: 'ev_body', name: 'body', functionId: project.functions[0].id, enabled: true, once: false,
  condition: { type: 'always' }, conditions: [], actions,
});
const caller = (project, action) => project.events.push({
  id: 'ev_call', name: 'call', sheetId: project.eventSheets[0].id, enabled: true, once: false,
  condition: { type: 'always' }, conditions: [], actions: [action],
});
const run = project => {
  validateProject(project);
  const state = createRuntime(project);
  stepRuntime(project, state, 1 / 60, new Set());
  return state;
};

test('a function runs with its arguments in scope and returns a value', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_score', name: 'ScoreBy', returnType: 'number',
    parameters: [{ name: 'amount', type: 'number', initial: 1 }] }];
  body(project, [{ type: 'addVariable', variable: 'side', value: { expr: 'parameter("amount")' } },
    { type: 'setReturnValue', value: { expr: 'parameter("amount") * 2' } }]);
  caller(project, { type: 'callFunction', function: 'ScoreBy', storeIn: 'result', arg1: { expr: '5' } });
  const state = run(project);
  assert.equal(state.variables.side, 5, 'the body ran with the argument');
  assert.equal(state.variables.result, 10, 'and its result landed in the caller\'s variable');
});

test('a function is not run until it is called', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_idle', name: 'Idle', returnType: 'none', parameters: [] }];
  body(project, [{ type: 'addVariable', variable: 'side', value: 1 }]);
  // No caller: the body must not run in the ordinary order, even though its sheet is enabled.
  const state = run(project);
  assert.equal(state.variables.side, 0);
});

test('a parameter the caller leaves out takes its initial value', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_default', name: 'WithDefault', returnType: 'number',
    parameters: [{ name: 'amount', type: 'number', initial: 7 }, { name: 'label', type: 'text', initial: 'hi' }] }];
  body(project, [{ type: 'setReturnValue', value: { expr: 'parameter("amount")' } },
    { type: 'setVariable', variable: 'side', value: { expr: 'len(parameter("label"))' } }]);
  caller(project, { type: 'callFunction', function: 'WithDefault', storeIn: 'result' });
  const state = run(project);
  assert.equal(state.variables.result, 7);
  assert.equal(state.variables.side, 2, 'text defaults travel too');
});

test('a function may call another, and each keeps its own parameters', () => {
  const project = fixture();
  project.functions = [
    { id: 'fn_outer', name: 'Outer', returnType: 'number', parameters: [{ name: 'amount', type: 'number', initial: 2 }] },
    { id: 'fn_inner', name: 'Inner', returnType: 'number', parameters: [{ name: 'amount', type: 'number', initial: 1 }] },
  ];
  project.events.push({ id: 'ev_inner_body', name: 'inner body', functionId: 'fn_inner', enabled: true, once: false,
    condition: { type: 'always' }, conditions: [],
    actions: [{ type: 'setReturnValue', value: { expr: 'parameter("amount") * 10' } }] });
  project.events.push({ id: 'ev_outer_body', name: 'outer body', functionId: 'fn_outer', enabled: true, once: false,
    condition: { type: 'always' }, conditions: [],
    actions: [{ type: 'callFunction', function: 'Inner', storeIn: 'result', arg1: { expr: '3' } },
      { type: 'setVariable', variable: 'side', value: { expr: 'parameter("amount")' } },
      { type: 'setReturnValue', value: { expr: 'global("result")' } }] });
  caller(project, { type: 'callFunction', function: 'Outer', storeIn: 'result', arg1: { expr: '4' } });
  const state = run(project);
  assert.equal(state.variables.side, 4, 'the outer parameter survived the inner call');
  assert.equal(state.variables.result, 30, 'and the inner result came back');
});

test('a call to a function that does not exist is refused while the rule is written', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_known', name: 'Known', returnType: 'none', parameters: [] }];
  caller(project, { type: 'callFunction', function: 'Unknown', storeIn: '' });
  assert.throws(() => validateProject(project), /unknown function/i);
  project.events.at(-1).actions[0].function = 'Known';
  project.events.at(-1).actions[0].storeIn = 'missing';
  assert.throws(() => validateProject(project), /existing variable/i);
});

test('a function declaration is checked: names, types and parameters', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_bad', name: '1nope', returnType: 'none', parameters: [] }];
  assert.throws(() => validateProject(project), /Function names start/);
  project.functions[0].name = 'Fine';
  project.functions[0].returnType = 'bananas';
  assert.throws(() => validateProject(project), /return type/i);
  project.functions[0].returnType = 'number';
  project.functions[0].parameters = [{ name: 'a', type: 'number' }, { name: 'a', type: 'text' }];
  assert.throws(() => validateProject(project), /Duplicate parameter/);
});

test('a rule inside a function is validated against that function\'s parameters', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_one', name: 'One', returnType: 'number', parameters: [{ name: 'amount', type: 'number', initial: 0 }] }];
  body(project, [{ type: 'setReturnValue', value: { expr: 'parameter("amount")' } }]);
  validateProject(project);
  project.events[0].actions[0].value = { expr: 'parameter("missing")' };
  assert.throws(() => validateProject(project), /has no parameter/);
});

test('the tool can declare a function, and a rule can belong to it', async () => {
  const { applyTool } = await import('../server/tools.js');
  const project = createProject();
  const declared = applyTool(project, 'functions_set', { functions: [{ name: 'Award', returnType: 'number',
    parameters: [{ name: 'amount', type: 'number', initial: 3 }] }] });
  assert.equal(declared.changed, true);
  assert.deepEqual(declared.report.functions, ['Award/1 parameter(s)']);
  const withBody = applyTool(declared.project, 'events_add_rule', { name: 'body', functionId: declared.project.functions[0].id,
    condition: { type: 'always' }, actions: [{ type: 'setReturnValue', value: 1 }] });
  assert.equal(withBody.project.events.at(-1).functionId, declared.project.functions[0].id);
});

test('a function can be called from inside an expression, as Functions.Name(args)', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_double', name: 'Double', returnType: 'number',
    parameters: [{ name: 'amount', type: 'number', initial: 1 }] }];
  body(project, [{ type: 'setReturnValue', value: { expr: 'parameter("amount") * 2' } }]);
  caller(project, { type: 'setVariable', variable: 'result', value: { expr: 'Functions.Double(21) + 1' } });
  assert.equal(run(project).variables.result, 43, 'the returned value is the expression value');
});

test('an expression call validates the name and the number of arguments', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_double', name: 'Double', returnType: 'number',
    parameters: [{ name: 'amount', type: 'number', initial: 1 }] }];
  caller(project, { type: 'setVariable', variable: 'result', value: { expr: 'Functions.Missing(1)' } });
  assert.throws(() => validateProject(project), /unknown function: Functions\.Missing/i);

  project.events = [];
  caller(project, { type: 'setVariable', variable: 'result', value: { expr: 'Functions.Double(1, 2)' } });
  assert.throws(() => validateProject(project), /takes 1 parameter, not 2/i);

  project.events = [];
  caller(project, { type: 'setVariable', variable: 'result', value: { expr: 'Other.Double(1)' } });
  assert.throws(() => validateProject(project), /Unknown expression namespace: Other/);
});

test('an asynchronous function continues after a wait, with its parameters still in scope', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_later', name: 'Later', returnType: 'none', asynchronous: true,
    parameters: [{ name: 'amount', type: 'number', initial: 1 }] }];
  body(project, [{ type: 'setVariable', variable: 'side', value: 1 }, { type: 'wait', seconds: .2 },
    { type: 'setVariable', variable: 'side', value: { expr: 'parameter("amount") * 10' } }]);
  caller(project, { type: 'callFunction', function: 'Later', storeIn: '', arg1: { expr: '4' } });
  validateProject(project);
  const state = createRuntime(project);
  const trace = [];
  for (let frame = 0; frame < 12; frame++) { stepRuntime(project, state, .05, new Set()); trace.push(state.variables.side); }
  assert.equal(trace[0], 1, 'the caller did not wait for it');
  assert.equal(trace.slice(0, 4).every(value => value === 1), true, 'the body was parked');
  assert.equal(trace.at(-1), 40, 'and continued with its own parameter after the wait');
});

test('an asynchronous function has no result, and the sheet says so', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_later', name: 'Later', returnType: 'none', asynchronous: true, parameters: [] }];
  caller(project, { type: 'callFunction', function: 'Later', storeIn: 'result' });
  assert.throws(() => validateProject(project), /asynchronous and has no result to store/);

  project.events = [];
  caller(project, { type: 'setVariable', variable: 'result', value: { expr: 'Functions.Later()' } });
  assert.throws(() => validateProject(project), /asynchronous and has no value to read/);

  project.functions[0] = { id: 'fn_later', name: 'Later', returnType: 'number', asynchronous: true, parameters: [] };
  project.events = [];
  assert.throws(() => validateProject(project), /asynchronous function returns nothing/);
});

test('an asynchronous function cannot set a return value, and its name is an identifier', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_a', name: 'Later', returnType: 'none', asynchronous: true, parameters: [] }];
  body(project, [{ type: 'setReturnValue', value: 1 }]);
  assert.throws(() => validateProject(project), /Later is asynchronous and has no caller to return to/);

  // The name is what an expression calls, so it has to parse as one: `MyFunction`, not `My function`.
  const named = fixture();
  named.functions = [{ id: 'fn_b', name: 'My function', returnType: 'number', parameters: [] }];
  assert.throws(() => validateProject(named), /Function names start with a letter or underscore and use letters, digits and underscores/);
  named.functions[0].name = 'MyFunction';
  validateProject(named);
});

test('a function read through project_overview can be written back unchanged', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_later', name: 'Later', returnType: 'none', asynchronous: true,
    parameters: [{ name: 'amount', type: 'number', initial: 2 }, { name: 'label', type: 'text', initial: 'hi' }] }];
  const read = applyTool(project, 'project_overview', {}).report.functions;
  assert.deepEqual(read, [{ id: 'fn_later', name: 'Later', returnType: 'none', asynchronous: true,
    parameters: [{ name: 'amount', type: 'number', initial: 2 }, { name: 'label', type: 'text', initial: 'hi' }] }],
  'the reader answers the writer\'s own shape, asynchronous flag included');
  // Reading and writing it back keeps everything, which is what "read the project first" asks of an agent.
  const written = applyTool(project, 'functions_set', { functions: read }).project;
  assert.deepEqual(written.functions, project.functions);
});

test('a call with no function named, and a return value outside a function, are refused while writing', () => {
  const project = fixture();
  caller(project, { type: 'callFunction', function: '', storeIn: '' });
  assert.throws(() => validateProject(project), /A function call has to name the function/);

  const stray = fixture();
  caller(stray, { type: 'setReturnValue', value: 1 });
  assert.throws(() => validateProject(stray), /Set return value only belongs to a rule inside a function/);
  // Inside a body it is fine, which is the shape the fixture's own `body()` writes.
  const inside = fixture();
  project.functions = [{ id: 'fn_x', name: 'X', returnType: 'number', parameters: [] }];
  inside.functions = [{ id: 'fn_x', name: 'X', returnType: 'number', parameters: [] }];
  body(inside, [{ type: 'setReturnValue', value: 1 }]);
  validateProject(inside);
});

test('a sub-event of a function body runs once per call, not once as a child and again on its own', () => {
  // Every rule carrying a functionId was visited as a body rule, so a sub-event ran as part of its
  // parent *and* again from the top: a function whose body held a sub-event did its work twice.
  const project = fixture();
  project.functions = [{ id: 'fn_job', name: 'Job', returnType: 'number', parameters: [] }];
  body(project, [{ type: 'addVariable', variable: 'side', value: 1 }]);
  project.events.push({ id: 'ev_sub', name: 'sub', functionId: 'fn_job', parentId: 'ev_body',
    enabled: true, once: false, condition: { type: 'always' }, conditions: [],
    actions: [{ type: 'addVariable', variable: 'side', value: 10 }] });
  caller(project, { type: 'callFunction', function: 'Job' });
  const state = run(project);
  assert.equal(state.variables.side, 11, 'the body adds 1 and its sub-event adds 10, once each');

  stepRuntime(project, state, 1 / 60, new Set());
  assert.equal(state.variables.side, 22, 'and the same on the next frame');
});

test('a function that calls itself is stopped by name rather than by the host running out of stack', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_loop', name: 'Loop', returnType: 'number', parameters: [] }];
  body(project, [{ type: 'callFunction', function: 'Loop' }]);
  caller(project, { type: 'callFunction', function: 'Loop' });
  validateProject(project);
  const state = createRuntime(project);
  assert.throws(() => stepRuntime(project, state, 1 / 60, new Set()),
    /Function "Loop" is nested more than 100 calls deep/, 'the message names the function, not the interpreter');
});

test('a recursion that ends today still ends: 98 nested calls are allowed', () => {
  const project = fixture();
  project.functions = [{ id: 'fn_down', name: 'Down', returnType: 'number', parameters: [] }];
  project.variables.depth = 98;
  body(project, [{ type: 'subtractVariable', variable: 'depth', value: 1 }, { type: 'callFunction', function: 'Down' }]);
  project.events.at(-1).conditions = [{ type: 'expressionCompare', left: { expr: 'global("depth")' }, operator: '>', right: 0 }];
  caller(project, { type: 'callFunction', function: 'Down' });
  assert.equal(run(project).variables.depth, 0, 'it walked all ninety-eight');
});
