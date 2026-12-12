/**
 * The Agent chat: one conversation that can use every engine tool.
 *
 * It runs the same `applyTool` operations the MCP endpoint publishes against a copy of the
 * project, so anything the editor can do to a document the chat can do too — and the document
 * stays untouched until a turn finishes. A turn returns the edited copy; the studio applies it as
 * one undoable change, so the conversation can be rewound without losing the work around it.
 *
 * Only a compact description of the project travels with a message. A campaign is megabytes of
 * geometry and rules, and sending it would cost a context window per turn for facts the model
 * usually does not need: it asks for the records it wants with `project_overview`, `map_query`,
 * `events_query` and their neighbours, and edits with the targeted tools. Reading and rewriting
 * the whole document is what the paged tools exist to avoid.
 */

import { assistantSystemPrompt } from './deepseek.js';
import { forModel } from './payload-compact.js';
import { catalogIndex, offeredToolNames } from './tool-catalog.js';
import { applyTool, jsonSchemaForTool, toolDefinitions } from './tools.js';

/** One provider round is a tool step; a chat turn stops here rather than looping for ever. */
export const AGENT_ROUND_LIMIT = 10;
/** A whole turn shares one deadline, like the reviewed proposal flow. */
export const AGENT_TURN_TIMEOUT_MS = 120000;
/** Earlier exchanges are carried as text, so a long chat cannot crowd out the context. */
export const AGENT_HISTORY_MESSAGES = 24;
export const MAX_AGENT_PROMPT = 8000;
/** The whole document is these tools' job; a chat edits records, it does not ferry projects. */
export const AGENT_EXCLUDED_TOOLS = ['project_get', 'project_replace'];

const CHAT_DIRECTIVE = ' You are answering in the editor\'s Agent window, as a conversation rather '
  + 'than a single draft. Work the way a mapper does: ask for what you need, then change that. Start '
  + 'with project_overview, read the exact records with map_query, events_query, assets_query or '
  + 'hud_query, check command shapes with events_catalogue, then edit with the targeted tools '
  + '(map_*, sector_update, entity_set_*, events_add_rule, hud_element_*, actor_update, ...). Never '
  + 'rewrite the whole document: there is no project_replace here, and project_get is not needed '
  + 'either. Read playtest logs before guessing why a level misbehaves. Changes are applied at the '
  + 'end of the turn as one undoable step, so do not ask for approval and do not describe a draft as '
  + 'pending; say what you changed. Only the tools this message needs are loaded: search with '
  + 'tools_search when the tool you want is not in the list, or call it by name from the index. '
  + 'Query answers are compact — records may arrive as {$cols,$rows} tables, so read them column by '
  + 'column, and payload_get returns any answer uncompressed. When you are only answering a '
  + 'question, call no tool. Keep replies short enough to read in a chat.';

/**
 * What travels with a message instead of the project.
 *
 * Counts and names are enough to choose a tool; anything more is a query away. Kept to a few
 * kilobytes so a turn costs tokens for the work, not for the map.
 */
export function agentContext(project) {
  const byType = {};
  for (const entity of project.map?.entities || []) byType[entity.type] = (byType[entity.type] || 0) + 1;
  const byAssetKind = {};
  for (const asset of project.assets || []) byAssetKind[asset.kind] = (byAssetKind[asset.kind] || 0) + 1;
  return {
    title: project.title,
    counts: {
      entities: (project.map?.entities || []).length, entityTypes: byType,
      walls: (project.map?.walls || []).length, sectors: (project.map?.sectors || []).length,
      brushes: (project.map?.brushes || []).length, paths: (project.paths || []).length,
      events: (project.events || []).length, assets: byAssetKind,
      hudElements: (project.hud?.elements || []).length, actors: (project.actors || []).length,
    },
    sheets: (project.eventSheets || []).map(sheet => `${sheet.id}:${sheet.name}${sheet.section ? ` (${sheet.section}/${sheet.phase})` : ''}`),
    levels: project.game ? (project.game.levels || []).map(level => `${level.id}:${level.name}`) : null,
    hud: project.hud ? `${project.hud.width}x${project.hud.height}, ${(project.hud.elements || []).length} elements` : null,
    variables: Object.keys(project.variables || {}).length,
    how: 'Call project_overview for detail, then map_query/events_query/assets_query/hud_query for records.',
  };
}

/**
 * The index that stands in for the tool schemas a turn is not handed.
 *
 * It is part of the system prompt because it never changes: the same bytes every request, so
 * the provider's cache keeps it, while the schemas it replaces would be thirty-five kilobytes
 * of record the conversation pays for again on every round.
 */
export function agentToolIndex() {
  return `\n\nEngine tools this turn was not handed. Call tools_search, or call one directly by name with these arguments:\n${catalogIndex(toolDefinitions)}`;
}

/**
 * The tool list the chat is offered: the core reads, `tools_search` and `payload_get`, plus the
 * domains the message points at and anything a search has added. The whole-document tools stay out.
 */
export function agentTools({ prompt = '', activated = [] } = {}) {
  const names = offeredToolNames(toolDefinitions, { prompt, activated, exclude: AGENT_EXCLUDED_TOOLS });
  return toolDefinitions.filter(tool => names.includes(tool.name)).map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: jsonSchemaForTool(tool) },
  }));
}

/** Bytes of the request that is not conversation: system prompt, tool schemas, project context. */
export function agentRequestBudget({ tools = agentTools(), context = {} } = {}) {
  return {
    systemChars: assistantSystemPrompt().length + CHAT_DIRECTIVE.length + agentToolIndex().length,
    toolSchemaChars: JSON.stringify(tools).length,
    contextChars: JSON.stringify(context).length,
    tools: tools.length,
  };
}

/**
 * Runs one turn of the conversation.
 *
 * `history` is the finished exchanges (`{role, content}`) the caller kept; a compact description of
 * the project accompanies every turn, so the model can never answer from a document two edits out of
 * date without paying for the document itself.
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
  const context = agentContext(project);
  const messages = [
    { role: 'system', content: assistantSystemPrompt() + CHAT_DIRECTIVE + agentToolIndex() },
    ...history.slice(-AGENT_HISTORY_MESSAGES).map(entry => ({ role: entry.role, content: entry.content })),
    { role: 'user', content: JSON.stringify({ request: prompt, project: context }) },
  ];
  // The offered list grows as the turn discovers tools, so it is rebuilt for every round: a tool
  // the model found with `tools_search` is only usable from the round after the one that found it.
  const activated = new Set();
  let toolNames = offeredToolNames(toolDefinitions, { prompt, exclude: AGENT_EXCLUDED_TOOLS });
  const providerTools = names => toolDefinitions.filter(tool => names.includes(tool.name)).map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: jsonSchemaForTool(tool) },
  }));
  // Provider-reported counts, plus the size of what the studio actually sent, so the window can
  // show the real cost of a turn instead of an estimate.
  const usage = { requests: 0, promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0,
    sentChars: messages.reduce((total, message) => total + String(message.content).length, 0) + JSON.stringify(providerTools(toolNames)).length,
    // What compression saved: characters of tool payload the model would otherwise have read.
    payloadSaved: 0, payloadCount: 0, toolsOffered: toolNames.length };
  const runs = [];
  // Closing the Agent window closes the request too, so a discarded conversation stops costing
  // provider time; the deadline still bounds a turn whose window stays open.
  const deadline = AbortSignal.timeout(deadlineMs);
  const abort = signal ? AbortSignal.any([deadline, signal]) : deadline;
  for (let round = 0; round < roundLimit; round++) {
    const response = await fetchImpl('https://api.deepseek.com/chat/completions', {
      method: 'POST', signal: abort,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, tools: providerTools(toolNames), stream: false, max_tokens: 4096 }),
    });
    if (!response.ok) throw new Error(`DeepSeek request failed (HTTP ${response.status}). Check provider credentials, quota and availability.`);
    const body = await response.json();
    usage.requests += 1;
    usage.promptTokens += Number(body.usage?.prompt_tokens) || 0;
    usage.completionTokens += Number(body.usage?.completion_tokens) || 0;
    usage.cachedPromptTokens += Number(body.usage?.prompt_cache_hit_tokens) || 0;
    const message = body.choices?.[0]?.message;
    if (!message || message.role !== 'assistant') throw new Error('DeepSeek returned an invalid assistant response');
    if (!message.tool_calls?.length) {
      const reply = typeof message.content === 'string' ? message.content.trim() : '';
      if (!reply) throw new Error('DeepSeek returned an empty response');
      return { reply, project: runs.some(run => run.changed) ? draft : null,
        changed: runs.some(run => run.changed), tools: runs, usage,
        budget: agentRequestBudget({ tools: providerTools(toolNames), context }) };
    }
    if (!Array.isArray(message.tool_calls) || message.tool_calls.length > 20) throw new Error('DeepSeek returned too many tool calls');
    messages.push(message);
    for (const call of message.tool_calls) {
      let result, changed = false;
      try {
        if (!call.id || call.type !== 'function') throw new Error('Invalid function call');
        const name = call.function.name;
        if (AGENT_EXCLUDED_TOOLS.includes(name))
          throw new Error(`${name} is not available in the chat: read with project_overview and edit with the targeted tools`);
        // A tool the catalog index named but this turn was not handed still runs, and joins the
        // list from the next round on; refusing it would make the index a tease rather than a route.
        if (!toolNames.includes(name) && toolDefinitions.some(tool => tool.name === name)) {
          activated.add(name);
          toolNames = offeredToolNames(toolDefinitions, { prompt, activated: [...activated], exclude: AGENT_EXCLUDED_TOOLS });
        }
        const args = JSON.parse(call.function.arguments);
        restoreAssetSources(draft, name, args);
        const applied = applyTool(draft, name, args);
        if (applied.project) draft = applied.project;
        changed = Boolean(applied.changed);
        result = applied.report ?? { ok: true };
      } catch (error) {
        result = { error: error.message };
      }
      const compacted = forModel(result, { compact: call.function.name !== 'payload_get' });
      usage.payloadSaved += compacted.saved;
      if (compacted.ref) usage.payloadCount += 1;
      runs.push({ name: call.function.name, ok: !result?.error, changed, detail: result?.error || '' });
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(compacted.payload) });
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
