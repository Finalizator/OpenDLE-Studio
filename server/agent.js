/**
 * The Agent chat: one conversation that can use every engine tool.
 *
 * It runs the same `applyTool` operations the MCP endpoint publishes and DeepSeek proposes, against
 * a copy of the project, so anything the editor can do to a document the chat can do too — and the
 * document stays untouched until a turn finishes. A turn returns the edited copy; the studio applies
 * it as one undoable change, so the conversation can be rewound without losing the work around it.
 */

import { assistantSystemPrompt } from './deepseek.js';
import { applyTool, jsonSchemaForTool, toolDefinitions } from './tools.js';

/** One provider round is a tool step; a chat turn stops here rather than looping for ever. */
export const AGENT_ROUND_LIMIT = 10;
/** A whole turn shares one deadline, like the reviewed proposal flow. */
export const AGENT_TURN_TIMEOUT_MS = 120000;
/** Earlier exchanges are carried as text, so a long chat cannot crowd out the project. */
export const AGENT_HISTORY_MESSAGES = 24;
export const MAX_AGENT_PROMPT = 8000;

const CHAT_DIRECTIVE = ' You are answering in the editor\'s Agent window, as a conversation rather '
  + 'than a single draft. Changes you make with tools are applied to the open document at the end of '
  + 'the turn, as one undoable step, so do not ask for approval and do not describe a draft as still '
  + 'pending; say what you changed. When you are only answering a question, call no tool. Use '
  + 'project_get when you need to see the current document, and read playtest_logs before guessing '
  + 'why a level misbehaves. Keep replies short enough to read in a chat.';

/** Trimmed project for the model: asset sources are the bulk of a campaign and add no meaning. */
export function agentProjectSummary(project) {
  return { ...project, assets: (project.assets || []).map(({ src, ...metadata }) => metadata) };
}

export function agentTools() {
  return toolDefinitions.map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: jsonSchemaForTool(tool) },
  }));
}

/**
 * Runs one turn of the conversation.
 *
 * `history` is the finished exchanges (`{role, content}`) the caller kept; the project is described
 * on every turn, so the model can never answer from a document two edits out of date.
 */
export async function runAgentTurn({
  history = [], project, prompt, apiKey, model = 'deepseek-chat', fetchImpl = fetch,
  roundLimit = AGENT_ROUND_LIMIT, deadlineMs = AGENT_TURN_TIMEOUT_MS, signal = null,
}) {
  if (!apiKey) {
    const error = new Error('DeepSeek is not configured. Set a key in Menu → Agent (the gear), or set DEEPSEEK_API_KEY in the local .env and restart the server.');
    error.status = 503;
    throw error;
  }
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_AGENT_PROMPT) {
    const error = new Error(`The message must be 1-${MAX_AGENT_PROMPT} characters`);
    error.status = 400;
    throw error;
  }
  let draft = structuredClone(project);
  const summary = agentProjectSummary(project);
  if (JSON.stringify(summary).length > 500000) {
    throw new Error('This project exceeds the chat context budget. Use the MCP tools or a smaller map for AI editing.');
  }
  const messages = [
    { role: 'system', content: assistantSystemPrompt() + CHAT_DIRECTIVE },
    ...history.slice(-AGENT_HISTORY_MESSAGES).map(entry => ({ role: entry.role, content: entry.content })),
    { role: 'user', content: JSON.stringify({ request: prompt, project: summary }) },
  ];
  const tools = agentTools();
  const runs = [];
  // Closing the Agent window closes the request too, so a discarded conversation stops costing
  // provider time; the deadline still bounds a turn whose window stays open.
  const deadline = AbortSignal.timeout(deadlineMs);
  const abort = signal ? AbortSignal.any([deadline, signal]) : deadline;
  for (let round = 0; round < roundLimit; round++) {
    const response = await fetchImpl('https://api.deepseek.com/chat/completions', {
      method: 'POST', signal: abort,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, tools, stream: false, max_tokens: 4096 }),
    });
    if (!response.ok) throw new Error(`DeepSeek request failed (HTTP ${response.status}). Check provider credentials, quota and availability.`);
    const body = await response.json();
    const message = body.choices?.[0]?.message;
    if (!message || message.role !== 'assistant') throw new Error('DeepSeek returned an invalid assistant response');
    if (!message.tool_calls?.length) {
      const reply = typeof message.content === 'string' ? message.content.trim() : '';
      if (!reply) throw new Error('DeepSeek returned an empty response');
      return { reply, project: runs.some(run => run.changed) ? draft : null,
        changed: runs.some(run => run.changed), tools: runs };
    }
    if (!Array.isArray(message.tool_calls) || message.tool_calls.length > 20) throw new Error('DeepSeek returned too many tool calls');
    messages.push(message);
    for (const call of message.tool_calls) {
      let result, changed = false;
      try {
        if (!call.id || call.type !== 'function') throw new Error('Invalid function call');
        const args = JSON.parse(call.function.arguments);
        restoreAssetSources(draft, call.function.name, args);
        const applied = applyTool(draft, call.function.name, args);
        if (applied.project) draft = applied.project;
        changed = Boolean(applied.changed);
        result = applied.report ?? (call.function.name === 'project_get' ? agentProjectSummary(draft) : { ok: true });
      } catch (error) {
        result = { error: error.message };
      }
      runs.push({ name: call.function.name, ok: !result?.error, changed, detail: result?.error || '' });
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error(`The chat reached its ${roundLimit}-round tool limit. Nothing from this turn was applied; ask for a smaller step.`);
}

/** `project_replace` may omit `src` for an asset the project already has. */
function restoreAssetSources(draft, name, args) {
  if (name !== 'project_replace' || !Array.isArray(args.project?.assets)) return;
  const originals = new Map((draft.assets || []).map(asset => [asset.id, asset]));
  for (const asset of args.project.assets) {
    if (asset.src === undefined && originals.has(asset.id)) asset.src = originals.get(asset.id).src;
  }
}
