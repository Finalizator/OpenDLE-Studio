/**
 * The DeepSeek settings the Agent window can change, without editing `.env` and restarting.
 *
 * A key typed in the studio is stored in a local file that git ignores (`data/`), readable only by
 * the account running the studio, and it is never sent back to the page: the window may see whether
 * a key is configured and its last four characters, which is enough to recognise it. The environment
 * stays the fallback, so an existing `.env` keeps working and nothing is written until someone saves.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The models DeepSeek accepts, offered as suggestions; a host may name another one. */
export const DEEPSEEK_MODELS = ['deepseek-chat', 'deepseek-reasoner'];
export const PROVIDER_URL = 'https://api.deepseek.com/chat/completions';

const MAX_MODEL_LENGTH = 100;
const MIN_KEY_LENGTH = 8;

const badRequest = message => Object.assign(new Error(message), { status: 400 });

export function createAiSettings({ file, apiKey = '', model = 'deepseek-chat' } = {}) {
  const fromEnvironment = { apiKey: typeof apiKey === 'string' ? apiKey.trim() : '', model: model || 'deepseek-chat' };
  let saved = readSettings(file);

  const credentials = () => ({
    apiKey: saved.apiKey || fromEnvironment.apiKey,
    model: saved.model || fromEnvironment.model,
    source: saved.apiKey ? 'saved' : fromEnvironment.apiKey ? 'environment' : 'none',
  });

  /** What the window may know: no key, only how to recognise one. */
  const view = () => {
    const current = credentials();
    return {
      configured: Boolean(current.apiKey),
      model: current.model,
      source: current.source,
      keyHint: current.apiKey ? `…${current.apiKey.slice(-4)}` : '',
      models: DEEPSEEK_MODELS,
      file: current.source === 'saved',
    };
  };

  const update = request => {
    const next = { ...saved };
    let dirty = false;
    if (request.clearKey === true && next.apiKey) { next.apiKey = ''; dirty = true; }
    if (request.apiKey !== undefined) {
      const key = typeof request.apiKey === 'string' ? request.apiKey.trim() : '';
      if (key && key.length < MIN_KEY_LENGTH) throw badRequest(`An API key is at least ${MIN_KEY_LENGTH} characters`);
      if (key && /\s/.test(key)) throw badRequest('An API key cannot contain spaces');
      // An empty box means "keep the key already configured", which is what an obscured field shows.
      if (key) { next.apiKey = key; dirty = true; }
    }
    if (request.model !== undefined) {
      const name = typeof request.model === 'string' ? request.model.trim() : '';
      if (!name || name.length > MAX_MODEL_LENGTH || /\s/.test(name))
        throw badRequest(`The model name must be 1-${MAX_MODEL_LENGTH} characters without spaces`);
      next.model = name;
      dirty = true;
    }
    if (!dirty) return view();
    writeSettings(file, { apiKey: next.apiKey || '', model: next.model || '' });
    saved = { apiKey: next.apiKey || '', model: next.model || '' };
    return view();
  };

  /**
   * One tiny completion, so a saved key is proven rather than assumed.
   *
   * `request` may carry values that have not been saved yet, so the window can test a key before
   * committing it to disk.
   */
  const test = async ({ apiKey: key, model: name, fetchImpl = fetch } = {}) => {
    const credentialsToUse = {
      apiKey: typeof key === 'string' && key.trim() ? key.trim() : credentials().apiKey,
      model: typeof name === 'string' && name.trim() ? name.trim() : credentials().model,
    };
    if (!credentialsToUse.apiKey) throw badRequest('Set an API key first');
    const response = await fetchImpl(PROVIDER_URL, {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${credentialsToUse.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: credentialsToUse.model, stream: false, max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }] }),
    });
    if (!response.ok) {
      const detail = response.status === 401 ? 'the key was rejected'
        : response.status === 402 ? 'the account has no credit'
          : response.status === 429 ? 'the account is rate limited'
            : `the provider answered HTTP ${response.status}`;
      throw Object.assign(new Error(`DeepSeek is not usable: ${detail}`), { status: 502 });
    }
    const body = await response.json().catch(() => ({}));
    const replied = body?.choices?.[0]?.message;
    if (!replied) throw Object.assign(new Error('DeepSeek accepted the key but returned no completion'), { status: 502 });
    return { ok: true, model: credentialsToUse.model };
  };

  return { key: () => credentials().apiKey, model: () => credentials().model, view, update, test };
}

function readSettings(file) {
  if (!file || !existsSync(file)) return { apiKey: '', model: '' };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return {
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      model: typeof parsed.model === 'string' ? parsed.model.trim().slice(0, MAX_MODEL_LENGTH) : '',
    };
  } catch {
    // A damaged file must not stop the studio: fall back to the environment.
    return { apiKey: '', model: '' };
  }
}

function writeSettings(file, value) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  try { chmodSync(file, 0o600); } catch { /* the platform has no POSIX modes */ }
}
