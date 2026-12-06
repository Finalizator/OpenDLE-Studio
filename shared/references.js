/**
 * What in the project still names an object.
 *
 * Deleting an object used to be a one-line filter over `map.entities`, and everything that
 * pointed at it was left pointing at nothing: a spawn template, a path cue, a cue's own target and
 * a scene node's rule all survived the object and turned the project invalid — or, worse, stayed
 * "valid" and quietly stopped working. The guard that did exist only looked at `action.entityId`
 * on layout events, so three of the four kinds of reference were not even noticed.
 *
 * One module answers two questions for every kind of reference, so the guard and the dialog that
 * replaces it cannot drift apart:
 *
 * - *where is this object named* (`entityReferences`), and
 * - *take those names away* (`stripEntityReferences`), or *point them at something else*
 *   (`rewriteEntityReferences`).
 *
 * A reference is any command — a condition or an action — that names an object in `entityId`,
 * `otherId`, `templateId`, `zoneId`, nearest-pick `to`, or camera targets, plus the owner fields: an event's `ownerId` and a timeline cue's
 * `ownerId`. `$self`, `$player`, `$world` and `$all` are not objects and are left alone.
 * Literal object/property/count references inside command expressions count too.
 */

import { isExpression, expressionObjectReferences, rewriteExpressionObjects } from './expressions.js';

/** The fields a command can name an object in. */
export const REFERENCE_FIELDS = Object.freeze(['entityId', 'otherId', 'templateId', 'zoneId', 'to', 'camera', 'target', 'cameraFollow']);

const isObjectId = value => typeof value === 'string' && value.length > 0 && !value.startsWith('$');

/**
 * Fields on an object itself — not on a rule — that name another object.
 *
 * A camera names what it follows in `cameraFollow`, and the camera runtime resolves that string as
 * an id *or* a name, because the editor's picker offers the name. Neither field was ever scanned,
 * so the delete guard let the object go and `validateProject` then refused to commit the result.
 */
export const OBJECT_REFERENCE_FIELDS = Object.freeze(['cameraFollow', 'targetId']);

/** The objects a reference can name, indexed by id and by name. */
function objectLookup(project, scene) {
  const nodes = (scene ? scene.nodes : project?.map?.entities) || [];
  const byId = new Map(), byName = new Map();
  for (const node of nodes) {
    if (!node?.id) continue;
    byId.set(node.id, node);
    if (typeof node.name === 'string' && node.name && !byName.has(node.name)) byName.set(node.name, node);
  }
  return { nodes, byId, byName };
}

/** The object a reference string points at: an id first, then a name. */
function objectNamed(lookup, value) {
  if (!isObjectId(value)) return null;
  return lookup.byId.get(value) || lookup.byName.get(value) || null;
}

/** Every object a command names, with the field each name came from. */
export function commandTargets(command) {
  const found = [];
  for (const field of REFERENCE_FIELDS) if (isObjectId(command?.[field])) found.push({ field, id: command[field] });
  for (const [field, value] of Object.entries(command || {})) if (isExpression(value)) {
    for (const { id } of expressionObjectReferences(value)) if (isObjectId(id)) found.push({ field, id });
  }
  return found;
}

/** The commands of one event: its conditions first, then its actions. */
function eventCommands(event) {
  return [event?.condition, ...(event?.conditions || []), ...(event?.actions || [])].filter(Boolean);
}

/** Whether one event names any of `ids`, as an owner or inside a command. */
export function eventNamesAny(event, ids) {
  if (event?.ownerId && ids.has(event.ownerId)) return true;
  return eventCommands(event).some(condition => commandTargets(condition).some(target => ids.has(target.id)));
}

/**
 * Every place these objects are named.
 *
 * `scene` reads the events of that scene object instead of the layout's, because a scene keeps its
 * own rule list and its node ids are not layout ids. Each entry says where it lives so a dialog can
 * offer to open it: `sheetId` for an event's sheet, `timesheetId`/`cueId` for a cue.
 */
export function entityReferences(project, ids, { scene = null } = {}) {
  const wanted = ids instanceof Set ? ids : new Set([].concat(ids));
  const lookup = objectLookup(project, scene);
  // A target written as a name points at exactly the object that name belongs to.
  const wantedTarget = target => wanted.has(target.id)
    || wanted.has(objectNamed(lookup, target.id)?.id);
  const found = [];
  const events = scene ? scene.events || [] : project?.events || [];
  for (const event of events) {
    const owned = Boolean(event.ownerId && wanted.has(event.ownerId));
    const commands = eventCommands(event);
    const named = commands.flatMap(command => commandTargets(command)).filter(wantedTarget);
    if (!owned && !named.length) continue;
    found.push({
      source: 'event', id: event.id, name: event.name || event.id,
      sheetId: event.sheetId || null, ownerId: event.ownerId || null,
      owned, fields: [...new Set(named.map(target => target.field))],
      scene: Boolean(scene),
    });
  }
  // An object can also be named by another object rather than by a rule.
  for (const node of lookup.nodes) {
    if (wanted.has(node.id)) continue;
    for (const field of OBJECT_REFERENCE_FIELDS) {
      const target = objectNamed(lookup, node[field]);
      if (target && wanted.has(target.id)) {
        found.push({ source: 'object', id: node.id, name: node.name || node.id, field,
          ownerId: null, owned: false, fields: [field], scene: Boolean(scene) });
      }
    }
  }
  if (scene) return found;
  for (const sheet of project?.timesheets || []) {
    for (const cue of sheet.cues || []) {
      const owned = Boolean(cue.ownerId && wanted.has(cue.ownerId));
      const named = (cue.actions || []).flatMap(action => commandTargets(action)).filter(wantedTarget);
      if (!owned && !named.length) continue;
      found.push({
        source: 'cue', id: cue.id, name: cue.name || cue.id,
        timesheetId: sheet.id, timesheetName: sheet.name || sheet.id,
        cueTime: Number(cue.time) || 0, ownerId: cue.ownerId || null,
        owned, fields: [...new Set(named.map(target => target.field))],
      });
    }
  }
  return found;
}

/** True when anything at all names these objects. */
export function hasEntityReferences(project, ids, options = {}) {
  return entityReferences(project, ids, options).length > 0;
}

/**
 * Removes every name of these objects, in the same pass that deletes them.
 *
 * Owned events and events with a condition that names the object lose their entire branch:
 * removing a gate must never make its old actions unconditional. Action-only references are
 * removed individually, keeping other work and parent gates that still have children.
 */
export function stripEntityReferences(project, ids, { scene = null } = {}) {
  const wanted = ids instanceof Set ? ids : new Set([].concat(ids));
  const lookup = objectLookup(project, scene);
  const namesWanted = command => commandTargets(command).some(target => wanted.has(target.id)
    || wanted.has(objectNamed(lookup, target.id)?.id));
  // An object's own fields are cleared before anything else, so a camera that followed the
  // deleted object stops following instead of keeping a name nothing answers to.
  const clearObjectFields = () => {
    for (const node of lookup.nodes) {
      for (const field of OBJECT_REFERENCE_FIELDS) {
        const target = objectNamed(lookup, node[field]);
        if (target && wanted.has(target.id)) { delete node[field]; removed.fields += 1; }
      }
    }
  };
  const removed = { events: 0, commands: 0, cues: 0, actions: 0, fields: 0 };
  const events = (scene || project).events || [];
  const parents = new Set(events.map(event => event.parentId).filter(Boolean));
  const clean = (list, counter) => list.filter(command => {
    const named = namesWanted(command);
    if (named) removed[counter] += 1;
    return !named;
  });
  // Empty leaves go with their last action; parents can still gate surviving sub-events.
  const dropped = new Set();
  const keepEvent = event => {
    if (dropped.has(event.parentId)) {
      dropped.add(event.id); removed.events += 1; return false;
    }
    if (event.ownerId && wanted.has(event.ownerId)) { dropped.add(event.id); removed.events += 1; return false; }
    const conditionsBefore = [event.condition, ...(event.conditions || [])].filter(Boolean);
    if (conditionsBefore.some(namesWanted)) {
      dropped.add(event.id); removed.events += 1; return false;
    }
    const before = (event.actions || []).length;
    event.actions = clean(event.actions || [], 'commands');
    if (before && !event.actions.length && !parents.has(event.id)) {
      dropped.add(event.id); removed.events += 1; return false;
    }
    return true;
  };
  if (scene) { clearObjectFields(); scene.events = (scene.events || []).filter(keepEvent); return removed; }
  clearObjectFields();
  project.events = (project.events || []).filter(keepEvent);
  for (const sheet of project.timesheets || []) {
    sheet.cues = (sheet.cues || []).filter(cue => {
      if (cue.ownerId && wanted.has(cue.ownerId)) { removed.cues += 1; return false; }
      const before = (cue.actions || []).length;
      cue.actions = clean(cue.actions || [], 'actions');
      // A cue with nothing left to do at its time is noise, but one that never had an action is
      // left as the author made it.
      if (before > 0 && !cue.actions.length) { removed.cues += 1; return false; }
      return true;
    });
  }
  return removed;
}

/**
 * Points every name of these objects at a stand-in instead.
 *
 * This is the "keep the rules" answer to a delete: the object goes away and a blank placeholder
 * takes its place, so a script that was written around it survives and can be re-pointed later
 * rather than disappearing with it. `mapping` is `from → to`.
 */
export function rewriteEntityReferences(project, mapping, { scene = null } = {}) {
  const lookup = objectLookup(project, scene);
  // A reference written as a name is rewritten to the stand-in's id: an id resolves whether or
  // not the stand-in kept the name, and two objects may carry the same name.
  const resolve = value => {
    if (mapping.has(value)) return mapping.get(value);
    const object = objectNamed(lookup, value);
    return object && mapping.has(object.id) ? mapping.get(object.id) : null;
  };
  for (const node of lookup.nodes) {
    for (const field of OBJECT_REFERENCE_FIELDS) {
      const replacement = resolve(node[field]);
      if (replacement) node[field] = replacement;
    }
  }
  const translate = command => {
    if (!command) return;
    for (const field of REFERENCE_FIELDS) {
      const value = command[field];
      if (typeof value !== 'string') continue;
      const replacement = resolve(value);
      if (replacement) command[field] = replacement;
    }
    for (const [field, value] of Object.entries(command)) {
      if (isExpression(value)) command[field] = rewriteExpressionObjects(value, mapping);
    }
  };
  const rewrite = (event, ownersToo) => {
    if (!event) return;
    if (ownersToo && event.ownerId && mapping.has(event.ownerId)) event.ownerId = mapping.get(event.ownerId);
    for (const command of [event.condition, ...(event.conditions || []), ...(event.actions || [])]) translate(command);
  };
  if (scene) { for (const event of scene.events || []) rewrite(event, true); return; }
  for (const event of project?.events || []) rewrite(event, true);
  for (const sheet of project?.timesheets || []) {
    for (const cue of sheet.cues || []) {
      if (cue.ownerId && mapping.has(cue.ownerId)) cue.ownerId = mapping.get(cue.ownerId);
      for (const action of cue.actions || []) translate(action);
    }
  }
}

/**
 * A readable label for a reference, the way a dialog lists it.
 *
 * The sheet is named when the event belongs to one, because "Event sheet 1 · Gate opens" is
 * something the author can find, while an event id alone is not.
 */
export function referenceLabel(reference, { sheetName = null } = {}) {
  if (reference.source === 'object') {
    return `${reference.scene ? 'Scene object' : 'Object'} · ${reference.name}`;
  }
  if (reference.source === 'cue') {
    const at = Number.isFinite(reference.cueTime) ? ` at ${reference.cueTime.toFixed(2)}s` : '';
    return `${reference.timesheetName || 'Timesheet'} · ${reference.name}${at}`;
  }
  const where = sheetName || (reference.scene ? 'Scene events' : 'Event sheet');
  return `${where} · ${reference.name}`;
}
