import test from 'node:test';
import assert from 'node:assert/strict';
import { toolDefinitions } from '../server/tools.js';
import { CORE_TOOLS, catalogEntry, catalogIndex, catalogLine, domainOfName, domainsForPrompt, gistOf,
  offeredToolNames, searchToolNames } from '../server/tool-catalog.js';

test('tools are grouped into domains by what they touch', () => {
  assert.equal(domainOfName('hud_element_add'), 'hud');
  assert.equal(domainOfName('actor_update'), 'actors');
  assert.equal(domainOfName('events_add_rule'), 'events');
  assert.equal(domainOfName('sector_update'), 'map');
  assert.equal(domainOfName('environment_set_lighting'), 'world');
  assert.equal(domainOfName('game_level_select'), 'game');
  assert.equal(domainOfName('playtest_log_read'), 'debug');
  // Tools with no domain are the ones a message cannot open: whole-document tools and the meta
  // tools. Everything else either has a domain or is core with a schema of its own.
  const undomained = toolDefinitions.filter(tool => !domainOfName(tool.name)).map(tool => tool.name).sort();
  assert.deepEqual(undomained, ['assets_query', 'project_get', 'project_overview', 'project_replace', 'tools_search', 'payload_get'].sort());
  for (const name of undomained.filter(name => !CORE_TOOLS.includes(name)))
    assert.ok(['tools_search', 'payload_get', 'project_get', 'project_replace'].includes(name), `${name} would be unreachable`);
});

test('a message opens the domains it names', () => {
  assert.deepEqual(domainsForPrompt('make the imps fire faster'), ['actors']);
  assert.ok(domainsForPrompt('add a door to the corridor').includes('map'));
  assert.ok(domainsForPrompt('the hud health bar is wrong').includes('hud'));
  assert.ok(domainsForPrompt('the level crashes when it loads').includes('debug'));
  assert.deepEqual(domainsForPrompt('hello'), []);
});

test('a turn always gets the core reads, and only the domains it needs', () => {
  const vague = offeredToolNames(toolDefinitions, { prompt: 'hello' });
  for (const name of [...CORE_TOOLS, 'tools_search', 'payload_get']) assert.ok(vague.includes(name), `${name} is core`);
  assert.ok(vague.length <= 14, `a vague message should stay small, got ${vague.length}`);
  const actors = offeredToolNames(toolDefinitions, { prompt: 'the imps are too tough' });
  assert.ok(actors.includes('actor_update') && actors.includes('actor_list'));
  assert.equal(actors.includes('hud_set_layout'), false, 'a different domain does not travel with it');
  // An activation from a search joins the list, and an exclusion still wins over both.
  const activated = offeredToolNames(toolDefinitions, { prompt: 'hello', activated: ['hud_element_add'] });
  assert.ok(activated.includes('hud_element_add'));
  const excluded = offeredToolNames(toolDefinitions, { prompt: 'the hud is broken', exclude: ['project_get'] });
  assert.equal(excluded.includes('project_get'), false);
});

test('the index names every tool a turn was not handed, with its arguments', () => {
  const index = catalogIndex(toolDefinitions);
  for (const name of ['events_add_rule', 'map_add_entity', 'hud_set_layout', 'actor_update', 'shaders_set'])
    assert.ok(index.includes(name), `${name} must be reachable from the index`);
  assert.ok(index.includes('ownerId'), 'the index carries argument names, not only tool names');
  assert.equal(index.includes('project_overview'), false, 'a core tool travels with its schema already');
  assert.ok(index.length < 6000, `the index is ${index.length} characters`);
});

test('searching finds a tool by what it does, not only by its name', () => {
  assert.ok(searchToolNames(toolDefinitions, 'monster health').includes('actor_update'));
  assert.deepEqual(searchToolNames(toolDefinitions, '', { domain: 'hud', limit: 3 }).length, 3);
  assert.equal(searchToolNames(toolDefinitions, 'zzzz').length, 0);
  // Searching every domain eventually reaches every tool: nothing is unreachable.
  const reached = new Set();
  for (const domain of ['events', 'map', 'world', 'hud', 'actors', 'game', 'debug', 'other'])
    for (const name of searchToolNames(toolDefinitions, '', { domain, limit: 60 })) reached.add(name);
  const missing = toolDefinitions.filter(tool => !['tools_search', 'payload_get'].includes(tool.name) && !reached.has(tool.name));
  assert.deepEqual(missing.map(tool => tool.name), []);
});

test('a gist is one clipped clause', () => {
  assert.equal(gistOf('Rename the project.'), 'Rename the project');
  assert.ok(gistOf('A very long description '.repeat(20)).length <= 65);
  const entry = catalogEntry(toolDefinitions.find(tool => tool.name === 'events_add_rule'));
  assert.ok(entry.args.includes('condition') && entry.args.some(arg => arg.endsWith('?')), 'required and optional arguments are marked');
  assert.ok(catalogLine(toolDefinitions.find(tool => tool.name === 'project_overview')).length > 10);
});
