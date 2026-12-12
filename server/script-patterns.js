/**
 * Visual-script patterns: the shapes almost every level needs, written once on the server.
 *
 * The chat can author any rule it likes, and for something new that is what it should do. But a
 * pickup, a damaging floor and a message on entering an area are not new: asking a model to emit
 * them as rule JSON costs a few hundred tokens per rule for a shape the engine already knows, and
 * every field it has to remember is a chance to get one wrong. A pattern is one call with the two
 * or three numbers that actually vary — `{ pattern: 'pickup', ownerId, gives: 'health', amount: 25 }`
 * — and the rules that come out are the same rules the importer and the engine's own starters write.
 *
 * Patterns are declarative on purpose: `build` returns event records, `apply` validates the whole
 * project afterwards like every other tool, and nothing here touches the document's structure.
 */

import { newId } from '../shared/project.js';
import { AMMO_TYPES, WEAPONS } from '../shared/player-state.js';

const number = (value, fallback, min, max) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

/** A rule in the shape the engine stores: ordered, owned by an object when it is object-local. */
function rule(project, { name, sheetId, ownerId, once = false, condition, conditions = [], actions }) {
  return { id: newId('event'), name, sheetId, ...(ownerId ? { ownerId } : {}),
    enabled: true, once, condition, conditions, actions };
}

const DEFAULT_SHEET = 'Gameplay';

/** The sheet a pattern writes into, or the first gameplay sheet the project has. */
function sheetFor(project, section) {
  const sheets = project.eventSheets || [];
  return (sheets.find(sheet => sheet.name === section) || sheets.find(sheet => !sheet.section) || sheets[0])?.id;
}

const entityOf = (project, id) => (project.map?.entities || []).find(entity => entity.id === id);

export const SCRIPT_PATTERNS = [
  {
    id: 'pickup',
    purpose: 'An object the player collects by walking into it: grants health, armor, ammo or a weapon, then disappears.',
    params: ['ownerId (the item object)', 'gives health|armor|ammo name|weapon name', 'amount'],
    build(project, params) {
      const item = entityOf(project, params.ownerId);
      if (!item) throw new Error(`Unknown object ${params.ownerId}`);
      const gives = String(params.gives || 'health');
      const amount = number(params.amount, 1, 1, 1000000);
      let reward;
      if (gives === 'health') reward = { type: 'addPlayerStat', stat: 'health', value: amount, maximum: number(params.maximum, 100, 1, 1000000) };
      else if (gives === 'armor') reward = { type: 'addPlayerStat', stat: 'armor', value: amount, maximum: number(params.maximum, 100, 1, 1000000) };
      else if (AMMO_TYPES.includes(gives)) reward = { type: 'addAmmo', ammo: gives, amount };
      else if (WEAPONS.includes(gives)) reward = { type: 'setWeaponOwned', weapon: gives, owned: 'yes' };
      else throw new Error(`A pickup can give health, armor, ${AMMO_TYPES.join(', ')} or a weapon (${WEAPONS.join(', ')}), not ${gives}`);
      const actions = [reward];
      // A sound names an asset, so it is used only when the project has one to name.
      if (params.sound && (project.assets || []).some(asset => asset.name === params.sound)) actions.push({ type: 'playSound', sound: params.sound, volume: 0.7 });
      actions.push({ type: 'removeEntity', entityId: '$self' });
      return [rule(project, {
        name: `${item.name || 'Pickup'} / collect`, sheetId: sheetFor(project, DEFAULT_SHEET), ownerId: item.id,
        condition: { type: 'playerReachesEntity', entityId: '$self', distance: 36, height: 112, below: 32, reachOverSteps: 'yes' },
        actions,
      })];
    },
  },
  {
    id: 'zone_damage',
    purpose: 'A floor that hurts: every second the player stands inside a zone it costs health.',
    params: ['zoneId (an existing zone)', 'damage per tick', 'seconds between ticks'],
    build(project, params) {
      const zone = entityOf(project, params.zoneId);
      if (!zone || zone.type !== 'zone') throw new Error(`${params.zoneId} is not a zone`);
      return [rule(project, {
        name: `${zone.name || 'Zone'} / damage`, sheetId: sheetFor(project, DEFAULT_SHEET),
        condition: { type: 'playerInZone', zoneId: zone.id },
        conditions: [{ type: 'everySeconds', seconds: number(params.everySeconds, 1, 0.1, 3600) }],
        actions: [{ type: 'damagePlayer', damage: number(params.damage, 5, 0, 1000000) }],
      })];
    },
  },
  {
    id: 'zone_message',
    purpose: 'A line of text shown once each time the player enters a zone.',
    params: ['zoneId (an existing zone)', 'message', 'holdTime in seconds'],
    build(project, params) {
      const zone = entityOf(project, params.zoneId);
      if (!zone || zone.type !== 'zone') throw new Error(`${params.zoneId} is not a zone`);
      const message = String(params.message || '').trim();
      if (!message) throw new Error('A message pattern needs a message');
      return [rule(project, {
        name: `${zone.name || 'Zone'} / message`, sheetId: sheetFor(project, DEFAULT_SHEET), once: false,
        condition: { type: 'playerEnteredZone', zoneId: zone.id },
        actions: [{ type: 'showMessage', message, ...(params.holdTime ? { holdTime: number(params.holdTime, 3, 0.1, 60) } : {}) }],
      })];
    },
  },
];

export const patternCatalogue = () => SCRIPT_PATTERNS.map(({ id, purpose, params }) => ({ pattern: id, purpose, params }));

/**
 * Apply a pattern to a project. The caller validates afterwards, exactly as with any other tool:
 * a zone that does not exist, an object of the wrong type or a missing sheet fails there.
 */
export function applyScriptPattern(project, id, params = {}) {
  const pattern = SCRIPT_PATTERNS.find(candidate => candidate.id === id);
  if (!pattern) throw new Error(`Unknown script pattern ${id}; use events_pattern_list`);
  if (!sheetFor(project, DEFAULT_SHEET)) throw new Error('This project has no event sheet to write a rule into');
  const events = pattern.build(project, params);
  project.events = project.events || [];
  project.events.push(...events);
  return events;
}
