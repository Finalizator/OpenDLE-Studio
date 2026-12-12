/**
 * Which tools a turn is offered, and the index that keeps the rest reachable.
 *
 * Every tool schema travels with every request, and a turn is up to ten requests, so the list
 * itself is the largest fixed cost of a conversation: fifty-six schemas and their descriptions
 * are about thirty-five kilobytes that the model re-reads on each round, whether or not the
 * question has anything to do with sector geometry.
 *
 * The engine keeps its tools curated instead. A turn starts with a core set — the reads that
 * find and page records, plus `tools_search` and `payload_get` — and the domains the message
 * itself points at ("make the monsters faster" opens the actor tools). Everything else is
 * named in a compact index in the system prompt, one line each: the name, its arguments and one
 * clause of purpose. A model that wants one calls `tools_search` for the exact list, and a model
 * that calls a tool straight from the index still works: the call is executed, so the index is a
 * route rather than a tease.
 */

/** Domains, by tool-name prefix. `null` means the tool belongs to no domain and is always core. */
const DOMAINS = [
  ['events', /^(events_|event_sheet_|event_group_|functions_)/],
  ['map', /^(map_|sector_update|entity_set_|geometry_cut|paths_set|ramp_|project_set_title$)/],
  ['world', /^(environment_|camera_update|shaders_set|postfx_set)/],
  ['hud', /^hud_/],
  ['actors', /^actor_/],
  ['game', /^(game_|weapons_translate|engine_install|engine_add_)/],
  ['debug', /^(script_|playtest_|variables_set|signals_set|addons_list|actor_unsupported)/],
];

/**
 * Words that open a domain. They are matched against the message the author typed, not against
 * the tool list, so "the imp fires too fast" opens the actor tools and "light the corridor"
 * opens the world tools.
 */
const DOMAIN_WORDS = {
  events: /\b(event|events|rule|rules|script|scripts|trigger|triggers|behaviou?r|logic|condition|conditions|action|actions|flow)\b/i,
  map: /\b(map|level|room|rooms|corridor|sector|sectors|brush|brushes|wall|walls|door|doors|floor|floors|ceiling|geometry|entity|entities|object|objects|place|spawn|spray|terrain|ramp|path|prop|props|texture|textures|material|materials)\b/i,
  world: /\b(light|lights|lighting|sky|fog|shader|shaders|postfx|effects?|camera|environment|exposure|bloom|ssao|dark|bright)\b/i,
  hud: /\b(hud|menu|menus|interface|overlay|status ?bar|crosshair|element|elements|font|fonts)\b/i,
  actors: /\b(actor|actors|monster|monsters|enemy|enemies|imp|imps|demon|demons|zombie|zombies|decorate|hitpoints?|tough|tougher|weaker|damage)\b/i,
  game: /\b(campaign|episode|episodes|game|export|title|starting level|next level|menu flow)\b/i,
  debug: /\b(log|logs|error|errors|playtest|crash|crashes|acs|disassembly|broken|not working|fails?|failing|slow|lag)\b/i,
};

/** Tools a turn always gets: the reads that find records, and the two escape hatches. */
export const CORE_TOOLS = [
  'project_overview', 'map_query', 'events_query', 'events_get', 'events_catalogue',
  'assets_query', 'hud_query', 'script_list', 'playtest_log_list', 'playtest_log_read',
];
/** Tools the engine handles itself rather than through `applyTool`'s project switch. */
export const META_TOOLS = ['tools_search', 'payload_get'];

export function domainOfName(name) {
  for (const [domain, pattern] of DOMAINS) if (pattern.test(name)) return domain;
  return null;
}

const CLAUSE_MAX = 64;

/** The first sentence of a description, clipped at a word boundary: the index line's purpose. */
export function gistOf(description = '') {
  const sentence = String(description).split(/(?<=\.)\s/)[0].replace(/\s+/g, ' ').trim();
  if (sentence.length <= CLAUSE_MAX) return sentence.replace(/\.$/, '');
  const clipped = sentence.slice(0, CLAUSE_MAX);
  return `${clipped.slice(0, Math.max(clipped.lastIndexOf(' '), 24))}…`;
}

/** One index entry per tool: name, its argument names (`?` when optional), and its clause. */
export function catalogEntry(tool) {
  const args = Object.entries(tool.shape || {}).map(([key, schema]) => `${key}${schema?.isOptional?.() ? '?' : ''}`);
  return { name: tool.name, domain: domainOfName(tool.name), gist: gistOf(tool.description), args };
}

/** Argument lists are cut short: a long list costs more than it tells a model choosing a tool. */
const ARGS_SHOWN = 6;

export function catalogLine(tool) {
  const { name, gist, args } = catalogEntry(tool);
  const shown = args.length > ARGS_SHOWN ? [...args.slice(0, ARGS_SHOWN), '…'] : args;
  return `${name}(${shown.join(',')}) ${gist}`;
}

/**
 * The index that stands in for the schemas a turn is not offered. Grouped by domain so a model
 * can see the shape of the engine in a few hundred tokens instead of thirty-five kilobytes.
 */
export function catalogIndex(definitions) {
  const groups = new Map();
  for (const tool of definitions) {
    // A core tool travels with its schema, so the index would only repeat it.
    if (META_TOOLS.includes(tool.name) || CORE_TOOLS.includes(tool.name)) continue;
    const domain = domainOfName(tool.name) || 'other';
    if (!groups.has(domain)) groups.set(domain, []);
    groups.get(domain).push(catalogLine(tool));
  }
  return [...groups].map(([domain, lines]) => `${domain}:\n${lines.join('\n')}`).join('\n');
}

/** The domains a message points at. Keywords are cheap and predictable; the index covers the rest. */
export function domainsForPrompt(prompt = '') {
  const text = String(prompt);
  return Object.keys(DOMAIN_WORDS).filter(domain => DOMAIN_WORDS[domain].test(text));
}

/**
 * What a turn is offered at the start: the core reads, the meta tools, and every tool in the
 * domains the message mentions. `exclude` keeps the whole-document tools out of the chat.
 */
export function offeredToolNames(definitions, { prompt = '', activated = [], exclude = [] } = {}) {
  const domains = new Set(domainsForPrompt(prompt));
  const wanted = new Set([...CORE_TOOLS, ...META_TOOLS, ...activated]);
  for (const tool of definitions) {
    const domain = domainOfName(tool.name);
    if (domain && domains.has(domain)) wanted.add(tool.name);
  }
  return definitions.map(tool => tool.name)
    .filter(name => wanted.has(name) && !exclude.includes(name));
}

/**
 * Search the catalog. Matching is on the name, the domain and the description, so "monster
 * speed" and "actor_update" both land on the actor tools.
 */
export function searchToolNames(definitions, query = '', { domain = '', limit = 8 } = {}) {
  const words = String(query).toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 2);
  const scored = [];
  for (const tool of definitions) {
    if (META_TOOLS.includes(tool.name)) continue;
    const toolDomain = domainOfName(tool.name) || 'other';
    if (domain && toolDomain !== domain) continue;
    const name = tool.name.toLowerCase();
    const description = String(tool.description).toLowerCase();
    let score = 0;
    for (const word of words) {
      if (name.includes(word)) score += 3;
      else if (description.includes(word)) score += 1;
      if (toolDomain.includes(word)) score += 2;
    }
    if (!words.length) score = 1;
    if (score > 0) scored.push({ name: tool.name, score });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit).map(entry => entry.name);
}
