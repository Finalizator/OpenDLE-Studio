import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createApp } from '../server/index.js';
import { ProjectStore } from '../server/store.js';
import { createAiSettings, DEEPSEEK_MODELS } from '../server/ai-settings.js';

const folder = t => {
  const directory = mkdtempSync(join(tmpdir(), 'opendle-ai-settings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

test('a key saved in the studio wins over the environment, and the file is private', t => {
  const file = join(folder(t), 'ai-settings.json');
  const settings = createAiSettings({ file, apiKey: 'env-key-1234', model: 'deepseek-chat' });
  assert.equal(settings.view().source, 'environment');
  assert.equal(settings.view().keyHint, '…1234', 'the window sees a recognisable tail, never the key');

  const view = settings.update({ apiKey: 'sk-typed-in-the-studio', model: 'deepseek-reasoner' });
  assert.equal(view.source, 'saved');
  assert.equal(view.model, 'deepseek-reasoner');
  assert.equal(view.keyHint, '…udio');
  assert.deepEqual(view.models, DEEPSEEK_MODELS);
  assert.equal(view.configured, true);
  assert.equal(settings.key(), 'sk-typed-in-the-studio');
  assert.equal(statSync(file).mode & 0o777, 0o600, 'the credentials file is readable by its owner only');
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(stored.apiKey, 'sk-typed-in-the-studio');

  // A blank field means "keep the configured key", and forgetting it falls back to the environment.
  settings.update({ model: 'deepseek-chat' });
  assert.equal(settings.key(), 'sk-typed-in-the-studio');
  const cleared = settings.update({ clearKey: true });
  assert.equal(cleared.source, 'environment');
  assert.equal(settings.key(), 'env-key-1234');
});

test('a malformed key or model is refused instead of being stored', t => {
  const settings = createAiSettings({ file: join(folder(t), 'ai-settings.json') });
  assert.throws(() => settings.update({ apiKey: 'short' }), /at least 8 characters/);
  assert.throws(() => settings.update({ apiKey: 'sk- with a space' }), /cannot contain spaces/);
  assert.throws(() => settings.update({ model: '   ' }), /1-100 characters/);
  assert.throws(() => settings.update({ model: 'deepseek chat' }), /without spaces/);
  assert.equal(settings.view().configured, false);
});

test('a damaged settings file falls back to the environment instead of breaking the studio', t => {
  const file = join(folder(t), 'ai-settings.json');
  writeFileSync(file, 'not json at all');
  const settings = createAiSettings({ file, apiKey: 'env-key-9999' });
  assert.equal(settings.view().source, 'environment');
  assert.equal(settings.view().keyHint, '…9999');
});

test('testing a key asks the provider once and explains a refusal', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, authorization: options.headers.Authorization, model: body.model, maxTokens: body.max_tokens });
    if (body.model === 'bad-model') return { ok: false, status: 401, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'pong' } }] }) };
  };
  const settings = createAiSettings({ file: null, apiKey: 'sk-env-key-1234' });
  assert.deepEqual(await settings.test({ fetchImpl }), { ok: true, model: 'deepseek-chat' });
  assert.equal(calls[0].maxTokens, 1, 'the check costs one token');
  assert.equal(calls[0].authorization, 'Bearer sk-env-key-1234');
  await assert.rejects(settings.test({ apiKey: '', fetchImpl, model: 'bad-model' }), /key was rejected/);
  const empty = createAiSettings({ file: null });
  await assert.rejects(empty.test({ fetchImpl }), /Set an API key first/);
});

test('the settings endpoints save a key without ever returning it', async t => {
  const directory = folder(t);
  const aiSettingsFile = join(directory, 'ai-settings.json');
  const result = createApp({ store: new ProjectStore(), token: 'test-token', aiSettingsFile,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'pong' } }] }) }) });
  const server = createServer(result.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };

  const initial = await fetch(`${url}/api/ai/settings`, { headers }).then(response => response.json());
  assert.equal(initial.configured, false);

  const saved = await fetch(`${url}/api/ai/settings`, { method: 'PUT', headers,
    body: JSON.stringify({ apiKey: 'sk-live-key-abcdef', model: 'deepseek-reasoner' }) })
    .then(response => response.json());
  assert.equal(saved.configured, true);
  assert.equal(saved.model, 'deepseek-reasoner');
  assert.equal(JSON.stringify(saved).includes('sk-live-key-abcdef'), false, 'the key is never sent back');

  const session = await fetch(`${url}/api/session`, { headers }).then(response => response.json());
  assert.equal(session.deepseekConfigured, true, 'the studio sees the new key without a restart');
  assert.equal(session.model, 'deepseek-reasoner');

  const tested = await fetch(`${url}/api/ai/settings/test`, { method: 'POST', headers, body: '{}' })
    .then(response => response.json());
  assert.deepEqual(tested, { ok: true, model: 'deepseek-reasoner' });

  const bad = await fetch(`${url}/api/ai/settings`, { method: 'PUT', headers, body: JSON.stringify({ model: 'has space' }) });
  assert.equal(bad.status, 400);

  const cleared = await fetch(`${url}/api/ai/settings`, { method: 'PUT', headers, body: JSON.stringify({ clearKey: true }) })
    .then(response => response.json());
  assert.equal(cleared.configured, false);
});
