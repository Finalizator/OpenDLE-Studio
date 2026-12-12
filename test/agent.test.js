import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../server/index.js';
import { ProjectStore } from '../server/store.js';
import { createProject } from '../shared/project.js';
import { agentContext, agentRequestBudget, agentToolIndex, agentTools, runAgentTurn, AGENT_HISTORY_MESSAGES,
  AGENT_EXCLUDED_TOOLS } from '../server/agent.js';

/** A provider that answers with the queued assistant messages and records what it was sent. */
function provider(answers) {
  const requests = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    const answer = answers.shift();
    if (!answer) throw new Error('the provider was called more often than the fixture allows');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: answer }] }) };
  };
  return { fetchImpl, requests };
}

const call = (name, args, id = `call_${name}`) => ({
  id, type: 'function', function: { name, arguments: JSON.stringify(args) },
});

test('a turn applies its tools to a copy and returns the changed project', async () => {
  const project = createProject();
  const before = structuredClone(project);
  const { fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [call('map_add_entity', { type: 'light', name: 'Lamp', x: 64, y: 64 })] },
    { role: 'assistant', content: 'Added a light.' },
  ]);
  const result = await runAgentTurn({
    project, prompt: 'Add a light', apiKey: 'key', fetchImpl,
  });
  assert.equal(result.reply, 'Added a light.');
  assert.equal(result.changed, true);
  assert.deepEqual(result.tools, [{ name: 'map_add_entity', ok: true, changed: true, detail: '' }]);
  assert.equal(result.project.map.entities.filter(entity => entity.type === 'light').length, 1,
    'the returned project carries the change');
  assert.deepEqual(project, before, 'the document the caller passed in is untouched');
  assert.equal(result.project.map.entities.find(entity => entity.type === 'light').light.radius, 192,
    'the tool defaults apply in a chat exactly as in MCP');
});

test('a question with no tool call returns a reply and no project', async () => {
  const { fetchImpl } = provider([{ role: 'assistant', content: 'There are 3 objects.' }]);
  const result = await runAgentTurn({ project: createProject(), prompt: 'How many objects?', apiKey: 'key', fetchImpl });
  assert.equal(result.changed, false);
  assert.equal(result.project, null);
  assert.deepEqual(result.tools, []);
});

test('a refused tool is reported to the model and does not abort the turn', async () => {
  const { fetchImpl, requests } = provider([
    { role: 'assistant', content: '', tool_calls: [call('map_add_entity', { type: 'light', x: 'far', y: 0 })] },
    { role: 'assistant', content: 'That edit needs a number.' },
  ]);
  const result = await runAgentTurn({ project: createProject(), prompt: 'Add a light', apiKey: 'key', fetchImpl });
  assert.equal(result.reply, 'That edit needs a number.');
  assert.equal(result.changed, false);
  assert.equal(result.tools[0].ok, false);
  assert.match(result.tools[0].detail, /\S/);
  const sentBack = requests[1].messages.find(message => message.role === 'tool');
  assert.match(sentBack.content, /error/);
});

test('earlier exchanges travel with the next message, capped so the project keeps its room', async () => {
  const history = [];
  for (let index = 0; index < AGENT_HISTORY_MESSAGES + 6; index++) {
    history.push({ role: index % 2 ? 'assistant' : 'user', content: `message ${index}` });
  }
  const { fetchImpl, requests } = provider([{ role: 'assistant', content: 'ok' }]);
  await runAgentTurn({ history, project: createProject(), prompt: 'and now?', apiKey: 'key', fetchImpl });
  const messages = requests[0].messages;
  assert.equal(messages[0].role, 'system');
  assert.equal(messages.length, 1 + AGENT_HISTORY_MESSAGES + 1, 'system, the capped history and this turn');
  assert.equal(messages[1].content, `message ${6}`, 'the oldest exchanges are the ones dropped');
  assert.equal(messages.at(-1).role, 'user');
  assert.match(messages.at(-1).content, /"request":"and now\?"/);
});

test('a message carries a compact description, never the project', () => {
  // A shape like the imported campaign that motivated this: megabytes of geometry and rules.
  const project = createProject();
  project.map.entities = Array.from({ length: 400 }, (_, index) => ({ id: `entity_${index}`, type: 'enemy',
    name: `Imp ${index}`, x: index, y: index, angle: 0, spriteAsset: 'asset_sprite_with_a_long_name' }));
  project.map.walls = Array.from({ length: 1200 }, (_, index) => ({ id: `wall_${index}`, a: `v${index}`, b: `v${index + 1}`,
    color: '#808080', height: 128, right: { sectorId: 'room' } }));
  project.events = Array.from({ length: 900 }, (_, index) => ({ id: `event_${index}`, name: `Rule ${index}`,
    condition: { type: 'always' }, actions: [{ type: 'showMessage', message: `message number ${index}` }] }));
  project.assets = Array.from({ length: 300 }, (_, index) => ({ id: `asset_${index}`, name: `Picture ${index}`,
    kind: 'image', src: `data:image/png;base64,${'A'.repeat(2000)}` }));

  const context = agentContext(project);
  const size = JSON.stringify({ request: 'x', project: context }).length;
  assert.ok(size < 4000, `the context is ${size} characters, which is the point of not sending the project`);
  assert.equal(context.counts.entities, 400);
  assert.equal(context.counts.walls, 1200);
  assert.equal(context.counts.events, 900);
  assert.deepEqual(context.counts.assets, { image: 300 }, 'sizes by kind, not the assets themselves');
  assert.equal(JSON.stringify(context).includes('base64'), false, 'no asset bytes and no asset records');
  assert.equal(context.title, project.title, 'but the document is still identified');

  // And the turn's request is bounded the same way, whatever the project size.
  const budget = agentRequestBudget({ tools: agentTools(), context });
  assert.ok(budget.contextChars < 4000);
  // The fixed part is the system prompt, the tool index and the schemas of the tools this
  // message opened. The whole tool table is more than three times this, and it is what used to
  // travel with every round of every turn.
  assert.ok(budget.systemChars + budget.toolSchemaChars < 30000,
    `fixed overhead is ${budget.systemChars + budget.toolSchemaChars} characters`);
});

test('a tool the message did not open still runs when the model names it from the index', async () => {
  // "Hello" opens no domain, so the HUD tools are not offered. A model reading the index may
  // still call one, and that call has to work: the index is a route, not a tease.
  const { fetchImpl, requests } = provider([
    { role: 'assistant', content: '', tool_calls: [call('hud_install_default', {})] },
    { role: 'assistant', content: 'Installed the HUD.' },
  ]);
  const result = await runAgentTurn({ project: createProject(), prompt: 'Hello', apiKey: 'key', fetchImpl });
  assert.equal(result.changed, true);
  assert.equal(requests[0].tools.some(tool => tool.function.name === 'hud_install_default'), false, 'not offered at first');
  assert.equal(requests[1].tools.some(tool => tool.function.name === 'hud_install_default'), true, 'offered after it was used');
});

test('answer payloads are compressed, and the original stays retrievable', async () => {
  const project = createProject();
  for (let index = 0; index < 12; index++)
    project.map.entities.push({ id: `lamp_${index}`, name: `Lamp ${index}`, type: 'light', x: index * 32, y: 0, angle: 0 });
  const { fetchImpl, requests } = provider([
    { role: 'assistant', content: '', tool_calls: [call('map_query', { kind: 'entity', type: 'light', limit: 12 })] },
    { role: 'assistant', content: 'Twelve lamps.' },
  ]);
  const result = await runAgentTurn({ project, prompt: 'List the lights', apiKey: 'key', fetchImpl });
  const answer = JSON.parse(requests[1].messages.find(message => message.role === 'tool').content);
  assert.ok(answer.records.$cols.includes('id'), 'records travel as a table');
  assert.match(answer.$ref, /^p[0-9a-z]+$/, 'with a reference to the uncompressed payload');
  assert.ok(result.usage.payloadSaved > 0, 'and the turn reports what that saved');
  assert.equal(result.usage.payloadCount, 1);
});

test('the chat is not offered the tools that ferry whole projects', () => {
  for (const prompt of ['', 'add a rule to the map', 'fix the hud']) {
    const names = agentTools({ prompt }).map(tool => tool.function.name);
    for (const excluded of AGENT_EXCLUDED_TOOLS) assert.equal(names.includes(excluded), false, `${excluded} must not be offered`);
    for (const paged of ['project_overview', 'map_query', 'events_query', 'assets_query', 'hud_query', 'events_catalogue'])
      assert.ok(names.includes(paged), `${paged} must be offered instead`);
  }
});

test('a message opens the tools of the domains it names, and the index names the rest', () => {
  const names = prompt => agentTools({ prompt }).map(tool => tool.function.name);
  const vague = names('hello');
  assert.equal(vague.includes('events_add_rule'), false, 'a vague message does not pay for every schema');
  assert.ok(names('add a rule so the door opens').includes('events_add_rule'), 'an events message opens the rule tools');
  assert.ok(names('make the imps fire faster').includes('actor_update'), 'an actor message opens the actor tools');
  assert.ok(names('the hud health bar is wrong').includes('hud_element_update'), 'a HUD message opens the HUD tools');
  // Every tool the turn was not handed is still named, with its arguments, in the index.
  const index = agentToolIndex();
  for (const name of ['events_add_rule', 'map_add_entity', 'hud_set_layout', 'actor_update', 'environment_set_lighting'])
    assert.ok(index.includes(name), `${name} must be in the index`);
  assert.ok(index.length < 6000, `the index is ${index.length} characters`);
});

test('a turn reports what it really cost', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({
    choices: [{ message: { role: 'assistant', content: 'Done.' } }],
    usage: { prompt_tokens: 9000, completion_tokens: 40, prompt_cache_hit_tokens: 8000 } }) });
  const result = await runAgentTurn({ project: createProject(), prompt: 'Hi', apiKey: 'key', fetchImpl });
  assert.equal(result.usage.requests, 1);
  assert.equal(result.usage.promptTokens, 9000);
  assert.equal(result.usage.completionTokens, 40);
  assert.equal(result.usage.cachedPromptTokens, 8000);
  assert.ok(result.usage.sentChars > 0 && result.usage.sentChars < 100000, `sent ${result.usage.sentChars} characters`);
  assert.ok(result.budget.contextChars < 4000);
});

test('a closed window aborts the provider request instead of finishing the turn', async () => {
  let seen = null;
  const fetchImpl = async (url, options) => {
    seen = options.signal;
    // Real fetch rejects like this; a stub that ignored the signal would answer a cancelled turn.
    if (seen?.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'too late' } }] }) };
  };
  await assert.rejects(runAgentTurn({ project: createProject(), prompt: 'x', apiKey: 'key', fetchImpl,
    signal: AbortSignal.abort() }), /abort/i);
  assert.equal(seen.aborted, true, 'the provider call carries the window\'s abort signal');
});

test('a missing key, an empty message and the round limit are refused with a reason', async () => {
  await assert.rejects(runAgentTurn({ project: createProject(), prompt: 'x', apiKey: '' }), /not configured/);
  await assert.rejects(runAgentTurn({ project: createProject(), prompt: '   ', apiKey: 'key' }), /1-8000 characters/);
  // Every round asks for another tool and never answers.
  const fetchImpl = async () => ({ ok: true, status: 200,
    json: async () => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [call('project_get', {})] } }] }) });
  await assert.rejects(runAgentTurn({ project: createProject(), prompt: 'loop', apiKey: 'key', fetchImpl, roundLimit: 3 }),
    /3-round tool limit/);
});

async function fixture(t, options = {}) {
  // No settings file: a key saved in the studio must not change what these tests expect.
  const result = createApp({ store: new ProjectStore(), token: 'test-token', aiSettingsFile: null, ...options });
  const server = createServer(result.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  return { ...result, url: `http://127.0.0.1:${server.address().port}` };
}
const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };

test('the server keeps a conversation per window and destroys it when the window closes', async t => {
  const fake = provider([{ role: 'assistant', content: 'Hello.' }, { role: 'assistant', content: 'Still here.' }]);
  const { url, store } = await fixture(t, { apiKey: 'key', fetchImpl: fake.fetchImpl });
  const snapshot = store.snapshot();

  const opened = await fetch(`${url}/api/agent`, { method: 'POST', headers }).then(response => response.json());
  assert.ok(opened.sessionId);
  assert.equal(opened.configured, true);
  assert.equal(opened.model, 'deepseek-chat');
  assert.match(opened.mcp.url, /\/mcp$/);
  assert.ok(opened.tools.includes('project_replace'), 'the chat is offered the same tools MCP publishes');

  const answer = await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Hi', revision: snapshot.revision }) }).then(response => response.json());
  assert.equal(answer.reply, 'Hello.');
  assert.equal(answer.revision, snapshot.revision);
  assert.deepEqual(store.snapshot().project, snapshot.project, 'a chat turn does not save anything by itself');

  const followUp = await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Again', revision: snapshot.revision }) }).then(response => response.json());
  assert.equal(followUp.reply, 'Still here.');
  const second = fake.requests[1].messages;
  assert.equal(second.filter(message => message.role === 'user').length, 2,
    'the earlier question and this one are both present');
  assert.ok(second.some(message => message.role === 'assistant' && message.content === 'Hello.'),
    'and so is the earlier answer');

  const closed = await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'DELETE', headers }).then(response => response.json());
  assert.equal(closed.closed, true);
  assert.equal((await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Hello?', revision: snapshot.revision }) })).status, 404,
  'a destroyed conversation cannot be resumed');
  assert.equal(fake.requests.length, 2, 'the destroyed conversation never reaches the provider again');
});

test('a message may carry the open document, so unsaved edits are what the chat sees', async t => {
  const fake = provider([{ role: 'assistant', content: '', tool_calls: [call('map_add_entity', { type: 'light', name: 'Lamp', x: 8, y: 8 })] },
    { role: 'assistant', content: 'Added it.' }]);
  const { url, store } = await fixture(t, { apiKey: 'key', fetchImpl: fake.fetchImpl });
  const opened = await fetch(`${url}/api/agent`, { method: 'POST', headers }).then(response => response.json());
  const unsaved = createProject();
  unsaved.title = 'Unsaved title';
  const answer = await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Add a lamp', project: unsaved }) });
  assert.equal(answer.status, 200);
  const result = await answer.json();
  assert.equal(result.reply, 'Added it.');
  assert.equal(result.changed, true);
  assert.equal(result.project.map.entities.filter(entity => entity.type === 'light').length, 1);
  const seen = JSON.parse(fake.requests[0].messages.at(-1).content);
  assert.equal(seen.project.title, 'Unsaved title', 'the chat answered about the document that was sent');
  assert.equal(seen.project.map, undefined, 'the sent description holds counts, not the map');
  assert.notEqual(store.snapshot().project.title, 'Unsaved title', 'and nothing was stored by asking');

  const malformed = await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Break it', project: { title: 'only a title' } }) });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /not valid/);
});

test('a stale revision is refused when the document is too large to send', async t => {
  const fake = provider([{ role: 'assistant', content: 'never sent' }]);
  const { url } = await fixture(t, { apiKey: 'key', fetchImpl: fake.fetchImpl });
  const opened = await fetch(`${url}/api/agent`, { method: 'POST', headers }).then(response => response.json());
  const response = await fetch(`${url}/api/agent/${opened.sessionId}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Edit', revision: 12345 }) });
  assert.equal(response.status, 409);
  assert.equal(fake.requests.length, 0, 'the provider is not asked about a document that changed');
});

test('a forgotten window gives up its slot instead of blocking the studio', async t => {
  const fake = provider([]);
  const { url } = await fixture(t, { apiKey: 'key', fetchImpl: fake.fetchImpl });
  const open = () => fetch(`${url}/api/agent`, { method: 'POST', headers }).then(response => response.json());
  const ids = [];
  for (let index = 0; index < 4; index++) ids.push((await open()).sessionId);
  const fifth = await open();
  assert.ok(fifth.sessionId, 'a fifth window opens by taking over the oldest idle conversation');
  assert.notEqual(fifth.sessionId, ids[0]);
  assert.equal((await fetch(`${url}/api/agent/${ids[0]}`, { method: 'POST', headers,
    body: JSON.stringify({ prompt: 'Hello?', project: createProject() }) })).status, 404,
  'the evicted conversation is gone rather than silently resumed');

  await fetch(`${url}/api/agent/${ids[1]}`, { method: 'DELETE', headers });
  assert.ok((await open()).sessionId, 'and an explicitly closed window frees its slot too');
});
