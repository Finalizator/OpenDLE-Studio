/**
 * Two authoring scopes, both ordinary editable events:
 * - "object": logic owned by one object instance (`ownerId`) or applied to every
 *   instance of an object type (`forEachType`). This is local behaviour.
 * - "game": scene/engine-wide rules that are not bound to an object instance.
 * The runtime executes both in one top-to-bottom order; the split is authoring
 * structure, not a hidden engine difference.
 */
// Conditions that are true for one frame — an edge, or a sample the runtime consumes. They cannot be
// inverted: NOT of a consumed sample is true on every frame *but* the one it was sampled, which is a
// rule that runs two or three times a tic on a fast machine and never on a slow one.
export const TRIGGER_CONDITIONS = new Set(['onSignal', 'onStart', 'keyPressed', 'mouseMoved',
  'collisionStarted', 'collisionEnded', 'animationFinished', 'hudClicked', 'hudAnimationFinished',
  'hudStatChanged', 'entityDamaged', 'wallActivated', 'everySeconds', 'playerEnteredArea', 'playerEnteredZone',
  'oncePerTic']);

export function eventScope(event) {
  return event.ownerId !== undefined || event.forEachType ? 'object' : 'game';
}

export function eventScopeCounts(events) {
  const counts = { object: 0, game: 0, sheets: { engine: 0, game: 0, object: 0 } };
  for (const event of events) counts[eventScope(event)]++;
  return counts;
}

export function eventDepth(events, event) {
  const byId = new Map(events.map(event => [event.id, event]));
  let depth = 0;
  while (event.parentId) { event = byId.get(event.parentId); depth++; }
  return depth;
}

export function eventBranch(events, id) {
  const ids = new Set([id]);
  for (const event of events) if (ids.has(event.parentId)) ids.add(event.id);
  return ids;
}

export function removeEventBranch(project, id) {
  const ids = eventBranch(project.events, id);
  project.events = project.events.filter(event => !ids.has(event.id));
}

/** Removes a sheet's rules and groups only when no surviving commands reference those groups. */
export function removeEventSheet(project, id) {
  if (!(project.eventSheets || []).some(sheet => sheet.id === id)) throw new Error('Unknown event sheet');
  const groups = new Set((project.eventGroups || []).filter(group => group.sheetId === id).map(group => group.id));
  const holders = [project, ...(project.scenes || [])];
  const surviving = holders.flatMap(holder => (holder.events || []).filter(event => event.sheetId !== id));
  const cues = (project.timesheets || []).flatMap(sheet => sheet.cues || []);
  if ([...surviving, ...cues].some(event =>
    [event.condition, ...(event.conditions || []), ...(event.actions || [])].some(command => groups.has(command?.groupId)))) {
    throw new Error('This sheet contains groups referenced by other rules. Remove those references first.');
  }
  for (const holder of holders) if (holder.events) holder.events = holder.events.filter(event => event.sheetId !== id);
  project.eventSheets = project.eventSheets.filter(sheet => sheet.id !== id);
  if (project.eventGroups) project.eventGroups = project.eventGroups.filter(group => !groups.has(group.id));
}

export function setEventObjectContext(project, id, { ownerId, forEachType }) {
  if (ownerId && forEachType) throw new Error('Choose an owner or a for-each type, not both');
  const event = project.events.find(item => item.id === id);
  if (!event) throw new Error('Unknown event');
  if (event.parentId) throw new Error('Change the parent event to change its object context');
  const ids = eventBranch(project.events, id);
  const context = new Map([[id, { ownerId: ownerId || undefined, forEachType: forEachType || undefined }]]);
  const byId = new Map(project.events.map(item => [item.id, item]));
  for (const item of project.events) if (ids.has(item.id) && item.id !== id) {
    const parent = byId.get(item.parentId);
    const parentContext = context.get(item.parentId);
    // A for-each below a plain rule owns a local selection scope.
    const nestedLoop = parent.forEachType === undefined && item.forEachType !== undefined;
    if (nestedLoop && ownerId) throw new Error('Changing this rule would conflict with a nested for-each type');
    const next = nestedLoop
      ? { ownerId: undefined, forEachType: item.forEachType }
      : parentContext;
    if (parentContext.forEachType !== undefined && next.forEachType !== parentContext.forEachType)
      throw new Error('Changing this rule would conflict with a nested for-each type');
    context.set(item.id, next);
  }
  for (const item of project.events) if (ids.has(item.id)) {
    const next = context.get(item.id);
    delete item.ownerId;
    delete item.forEachType;
    if (next.ownerId !== undefined) item.ownerId = next.ownerId;
    if (next.forEachType !== undefined) item.forEachType = next.forEachType;
  }
}

export function moveEventBranch(project, id, direction) {
  const event = project.events.find(event => event.id === id);
  const siblings = project.events.filter(item => item.parentId === event.parentId && item.sheetId === event.sheetId && item.groupId === event.groupId);
  const target = siblings[siblings.indexOf(event) + direction];
  if (!target) throw new Error('No adjacent sibling event');
  const ids = eventBranch(project.events, id), branch = project.events.filter(event => ids.has(event.id));
  const remaining = project.events.filter(event => !ids.has(event.id));
  const targetIds = eventBranch(remaining, target.id);
  const position = direction < 0 ? remaining.findIndex(event => event.id === target.id)
    : remaining.findLastIndex(event => targetIds.has(event.id)) + 1;
  remaining.splice(position, 0, ...branch); project.events = remaining;
}

function sameContext(a, b) {
  return a.sheetId === b.sheetId && a.groupId === b.groupId && a.ownerId === b.ownerId && a.forEachType === b.forEachType;
}

/**
 * Whether `child` may become a sub-event of `parent`. The contexts must agree, except that a
 * for-each rule may nest inside a plain rule: it then iterates whatever that rule picked, which
 * is how GDevelop nests a loop under a condition. The reverse is still refused, because a plain
 * sub-event of a loop would silently escape the instance the loop is about.
 */
function canNest(child, parent) {
  return child.sheetId === parent.sheetId && child.groupId === parent.groupId && child.ownerId === parent.ownerId
    && (child.forEachType === parent.forEachType || parent.forEachType === undefined);
}

/**
 * Move a rule (with its sub-events) so it becomes a sibling of `targetId`, directly
 * before or after it. Used by dragging a row in the visual editor; the order of
 * `project.events` is the execution order, so this is also the order rules run in.
 */
export function moveEventBranchBeside(project, id, targetId, position = 'before') {
  if (id === targetId) return;
  if (position !== 'before' && position !== 'after') throw new Error(`Unknown drop position ${position}`);
  const event = project.events.find(item => item.id === id);
  const target = project.events.find(item => item.id === targetId);
  if (!event || !target) throw new Error('That rule no longer exists');
  const moved = eventBranch(project.events, id);
  if (moved.has(targetId)) throw new Error('A rule cannot be dropped inside itself');
  // Sub-events share their parent's sheet, group and object context, so a drop that
  // changed any of those would produce a structure the validator rejects.
  if (!sameContext(event, target)) throw new Error('Rules can only be reordered within the same sheet, group and object context');
  const branch = project.events.filter(item => moved.has(item.id));
  const remaining = project.events.filter(item => !moved.has(item.id));
  if (target.parentId === undefined) delete branch[0].parentId; else branch[0].parentId = target.parentId;
  const targetIndex = remaining.findIndex(item => item.id === targetId);
  const at = position === 'after'
    ? remaining.findLastIndex(item => eventBranch(remaining, targetId).has(item.id)) + 1
    : targetIndex;
  remaining.splice(at, 0, ...branch);
  project.events = remaining;
}

/** Re-parent a rule branch: indent it under another rule, or outdent it to top level. */
export function setEventParent(project, id, parentId = null) {
  const event = project.events.find(item => item.id === id);
  if (!event) throw new Error('That rule no longer exists');
  const moved = eventBranch(project.events, id);
  if (parentId !== null) {
    if (parentId === id || moved.has(parentId)) throw new Error('A rule cannot be dropped inside itself');
    const parent = project.events.find(item => item.id === parentId);
    if (!parent) throw new Error('That parent rule no longer exists');
    if (!canNest(event, parent)) throw new Error('Sub-events must share the parent rule sheet, group and object context');
    event.parentId = parentId;
    const branch = project.events.filter(item => moved.has(item.id));
    const remaining = project.events.filter(item => !moved.has(item.id));
    // Sub-events must stay contiguous with their parent, so the branch goes after the
    // parent's existing children.
    const descendants = eventBranch(remaining, parentId);
    const at = remaining.findLastIndex(item => descendants.has(item.id)) + 1;
    remaining.splice(at, 0, ...branch);
    project.events = remaining;
    return;
  }
  if (event.parentId === undefined) return;
  let oldParent = project.events.find(item => item.id === event.parentId);
  while (oldParent.parentId) oldParent = project.events.find(item => item.id === oldParent.parentId);
  delete event.parentId;
  const branch = project.events.filter(item => moved.has(item.id));
  const remaining = project.events.filter(item => !moved.has(item.id));
  // A top-level branch must follow the entire ancestor tree, not split its old siblings.
  const ancestorBranch = eventBranch(remaining, oldParent.id);
  const lastOfParent = remaining.findLastIndex(item => ancestorBranch.has(item.id));
  const at = lastOfParent >= 0 ? lastOfParent + 1 : remaining.length;
  remaining.splice(at, 0, ...branch);
  project.events = remaining;
}

/** Reorder the additional conditions of one rule (the first condition stays first). */
export function moveCondition(event, from, to) {
  const list = [event.condition, ...(event.conditions || [])];
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) throw new Error('Condition position is out of range');
  if (from === to) return;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  event.condition = list[0];
  if (list.length > 1) event.conditions = list.slice(1); else delete event.conditions;
}

/** Reorder one action of a rule. */
export function moveAction(event, from, to) {
  if (from < 0 || from >= event.actions.length || to < 0 || to >= event.actions.length) throw new Error('Action position is out of range');
  if (from === to) return;
  const [moved] = event.actions.splice(from, 1);
  event.actions.splice(to, 0, moved);
}

export function validateEventStructure(project, assert) {
  const sheets = new Map((project.eventSheets || []).map(sheet => [sheet.id, sheet]));
  const groups = new Map((project.eventGroups || []).map(group => [group.id, group]));
  const previous = new Map(), stack = [];
  for (const group of groups.values()) {
    if (group.sheetId !== undefined) assert(sheets.has(group.sheetId), 'Group references an unknown sheet');
  }
  const includes = new Map();
  for (const event of project.events) {
    // An include row names another sheet and runs its rules here. It carries no conditions, no
    // actions and no object context of its own, so the checks below do not apply to it.
    if (event.includes !== undefined) {
      assert(typeof event.includes === 'string' && event.includes.length <= 80, 'Include must name a sheet id');
      assert(sheets.has(event.includes), `Include names an unknown event sheet: ${event.includes}`);
      assert(event.parentId === undefined, 'An include is not a sub-event');
      // The row is a pointer, not a rule: it runs the named sheet's rules where it sits, and
      // nothing of its own is read. Validation used to accept a condition or an action on one and
      // the runtime then ignored it — a rule that is disabled or guarded and still runs is worse
      // than a refusal. The single `always` condition is the row's own shape, the one the editor
      // writes when it inserts one.
      const trivial = event.condition?.type === 'always' && !event.condition.inverted;
      assert(trivial && !(event.conditions || []).length && (event.conditionMode || 'and') === 'and',
        'An include row has no conditions of its own; guard the rule in the included sheet instead');
      assert(!(event.actions || []).length, 'An include row has no actions of its own; put them in the included sheet');
      assert(event.forEachType === undefined && event.ownerId === undefined && event.rails === undefined,
        'An include row has no object context of its own');
      // A sheet runs in one phase, and an include runs inside the including sheet's pass, so the
      // two have to agree — otherwise the included rules would either never run or run at a
      // different point in the frame than the sheet they were copied into claims.
      const own = sheets.get(event.sheetId), included = sheets.get(event.includes);
      if (own && included)
        assert((own.phase || 'afterPhysics') === (included.phase || 'afterPhysics'),
          `Include needs a sheet in the same phase: ${included.name} runs in ${included.phase || 'afterPhysics'}, ${own.name} in ${own.phase || 'afterPhysics'}`);
      includes.set(event.sheetId, [...(includes.get(event.sheetId) || []), event.includes]);
      previous.set(event.id, event);
      continue;
    }
    if (event.groupId !== undefined) {
      const group = groups.get(event.groupId);
      assert(group && group.sheetId === event.sheetId, 'Event group must exist in the same sheet');
    }
    // Object-scope sheets are contracts: they only hold object-local rules.
    // Engine/game sheets remain permissive so imported projects stay valid.
    if (sheets.get(event.sheetId)?.section === 'object') {
      assert(event.ownerId !== undefined || event.forEachType,
        'An object script sheet can only contain object-owned or for-each rules');
    }
    if (event.parentId !== undefined) {
      const parent = previous.get(event.parentId);
      assert(parent, 'Sub-event parent must precede it');
      assert(stack.includes(parent.id), 'Sub-events must remain contiguous with their parent');
      assert(parent.sheetId === event.sheetId && parent.groupId === event.groupId, 'Sub-events must share their parent sheet and group');
      assert(parent.ownerId === event.ownerId && (parent.forEachType === event.forEachType || parent.forEachType === undefined),
        'Sub-events must share their parent object context');
      while (stack.at(-1) !== parent.id) stack.pop();
    } else stack.length = 0;
    assert(stack.length < 16, 'Sub-events may nest at most 16 levels');
    stack.push(event.id); previous.set(event.id, event);
  }
  // Includes form a graph, and a cycle in it would run the same sheet for ever. A diamond — two
  // sheets including a third — is fine and runs that third sheet twice, which is what an include
  // means; only a sheet reaching itself is refused.
  for (const start of includes.keys()) {
    const seen = new Set([start]), queue = [...(includes.get(start) || [])];
    while (queue.length) {
      const next = queue.shift();
      assert(next !== start, `Event sheet includes form a cycle at ${start}`);
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(includes.get(next) || []));
    }
  }
}
