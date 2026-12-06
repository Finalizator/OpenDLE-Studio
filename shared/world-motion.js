import { sectorAt, sectorGeometry } from './sectors.js';
import { PLAYER_CYLINDER } from './gravity.js';
import { floorAt, entityHeight, soundEvent, sectorSoundPosition } from './combat.js';
import { doomSpecialBehaviour, doomSpecialName } from './doom-specials.js';
import { specialName } from './line-specials.js';
import { acsScriptStepRules, programFor } from './map-scripts.js';

function intersection(a, b, wall) {
  const dx = b.x - a.x, dy = b.y - a.y, sx = wall.end.x - wall.start.x, sy = wall.end.y - wall.start.y;
  const cross = dx * sy - dy * sx;
  if (Math.abs(cross) < 1e-9) return null;
  const qx = wall.start.x - a.x, qy = wall.start.y - a.y;
  const t = (qx * sy - qy * sx) / cross, u = (qx * dy - qy * dx) / cross;
  return t > 1e-6 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

// Doom's P_UseLines reach: every line whose bounding box touches the player's box
// grown by 64 units can be activated, not just the line straight ahead.
const USE_REACH = 64;

/** Doom's tic rate, and the most crush tics one drawn frame may apply after a stall. */
const TIC = 35, MAX_CRUSH_TICS = 4;

function segmentDistance(point, wall) {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq ? Math.max(0, Math.min(1, ((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / lengthSq)) : 0;
  const x = wall.start.x + dx * t, y = wall.start.y + dy * t;
  return { distance: Math.hypot(point.x - x, point.y - y), x, y };
}

/**
 * The walls the player is using, from one press of the use key.
 *
 * Doom's `P_UseLines` walks every line in reach and activates the ones with a special;
 * a plain wall in front never stops a door behind it from being used, and a door is still
 * used when the player stands beside it instead of aiming straight at it. Returning both
 * the nearest wall (`use`, for hand-written rules on any wall) and the nearest wall that
 * carries a special (`special`, for the generated door/lift/exit rules) keeps both.
 */
export function useWall(state) {
  const a = state.player, facing = { x: Math.cos(a.angle), y: Math.sin(a.angle) };
  const b = { x: a.x + facing.x * USE_REACH, y: a.y + facing.y * USE_REACH };
  const floor = floorAt(state, a);
  let nearest = 2, selected = null, specialT = 2, specialWall = null, reachScore = Infinity, reachWall = null;
  for (const wall of state.walls) {
    if (wall.special) {
      const { distance, x, y } = segmentDistance(a, wall);
      // A line the player faces wins over one behind them, then the nearest wins.
      const aimed = (x - a.x) * facing.x + (y - a.y) * facing.y > 0 ? 0 : USE_REACH;
      const score = aimed + distance;
      if (distance <= USE_REACH && score < reachScore) { reachScore = score; reachWall = wall.id; }
    }
    const t = intersection(a, b, wall);
    if (t === null) continue;
    if (wall.special && t < specialT) { specialT = t; specialWall = wall.id; }
    if (t >= nearest) continue;
    const front = state.sectors.find(sector => sector.id === wall.right?.sectorId);
    const back = state.sectors.find(sector => sector.id === wall.left?.sectorId);
    if (!wall.special && front && back && !wall.solid && Math.min(front.ceilingHeight, back.ceilingHeight) > floor + 48) continue;
    nearest = t; selected = wall.id;
  }
  return { use: selected, special: specialWall ?? reachWall };
}

/** How close a moving player must come to a line for it to count as walked into. */
export const PLAYER_TOUCH = PLAYER_CYLINDER.radius + 2;

// Walls each state's player was already standing against after the last movement. A line fires
// when contact begins, not on every frame of the same contact, so walking past a repeatable
// trigger once still fires it once. A WeakMap keeps this out of the save format.
const touchedLines = new WeakMap();

export function crossedWalls(state, previous, { touch = 0 } = {}) {
  // One pass and one Set: this runs on every frame the player moves, and the two
  // intermediate arrays of a filter/map chain were pure garbage.
  const crossed = new Set();
  const wasTouching = touchedLines.get(state) ?? new Set();
  const touching = new Set();
  // Doom runs a walk special for every line the player's bounding box hit while moving
  // (`spechit`), not only for the ones the movement crossed. A shut door stops the player
  // outside its own line, so a crossing-only test never fires and a W1/DR door never opens.
  // Standing still hits nothing, so the touch test only applies to a movement.
  const moved = touch > 0 && (previous.x !== state.player.x || previous.y !== state.player.y);
  for (const wall of state.walls) {
    const hit = intersection(previous, state.player, wall) !== null;
    if (!hit && !(moved && wall.special && segmentDistance(state.player, wall).distance <= touch)) continue;
    if (moved) touching.add(wall.id);
    // Contact beginning is the trigger: a line a player is already standing against has been
    // walked into once, and walking on across it is not a second crossing.
    if (!wasTouching.has(wall.id)) crossed.add(wall.id);
  }
  touchedLines.set(state, touching);
  return crossed;
}

export function sectorMotionAllowed(sector, surface, { authoredDoor = false, authoredElevator = false } = {}) {
  if (sector?.door && surface === 'ceilingHeight' && !authoredDoor && sector.door.activation !== 'native') return false;
  return !(sector?.elevator && (surface === 'floorHeight' || sector.elevator.moveCeiling) &&
    !authoredElevator && sector.elevator.activation !== 'native');
}

export function moveSector(state, action, { authoredDoor = false, authoredElevator = false } = {}) {
  const key = `${action.sectorId}:${action.surface}`, sector = state.sectors.find(sector => sector.id === action.sectorId);
  // An authored door owns its ceiling movement. Legacy linedef/ACS translations and
  // generic plane actions must not bypass its selected activation mode.
  if (!sectorMotionAllowed(sector, action.surface, { authoredDoor, authoredElevator })) return false;
  if (sector?.door && action.surface === 'ceilingHeight' && !authoredDoor) {
    const door = sector.door, origins = sector.moverOrigins;
    const endpoint = height => Math.abs(height - origins?.lower) < .5 ? door.closedHeight ?? height
      : Math.abs(height - origins?.upper) < .5 ? door.openHeight ?? height : height;
    action = { ...action, height: endpoint(action.height),
      ...(action.returnMode !== 'stay' ? { returnHeight: endpoint(action.returnHeight ?? origins?.origin ?? sector.ceilingHeight) } : {}),
      speed: door.speed ?? action.speed };
  }
  if (sector?.elevator && (action.surface === 'floorHeight' || sector.elevator.moveCeiling) && !authoredElevator) {
    const elevator = sector.elevator;
    const ceilingOffset = action.surface === 'ceilingHeight' ? sector.ceilingHeight - sector.floorHeight : 0;
    const origins = sector.moverOrigins;
    const endpoint = height => Math.abs(height - ceilingOffset - origins?.lower) < .5
      ? (elevator.lowerHeight ?? height - ceilingOffset) + ceilingOffset
      : Math.abs(height - ceilingOffset - origins?.upper) < .5
        ? (elevator.upperHeight ?? height - ceilingOffset) + ceilingOffset : height;
    action = { ...action, height: endpoint(action.height),
      ...(action.returnMode !== 'stay' ? { returnHeight: endpoint(action.returnHeight ?? origins?.origin ?? sector.floorHeight) } : {}),
      speed: elevator.speed ?? action.speed };
  }
  if (action.surface === 'floorHeight' && sector?.elevator?.moveCeiling) action = { ...action, moveCeiling: true };
  const existing = state.sectorMotions.get(key);
  if (existing) {
    if (existing.surface === 'ceilingHeight') {
      // A door waiting at the top closes the moment it is used again (`DDoor::Activate` sends a
      // parked door's direction to -1); flipping it back to "opening" instead restarted the full
      // 150-tic wait, so pressing use on an open door did nothing visible for five seconds.
      if (existing.direction === 'return' && existing.waiting > 0) existing.waiting = 0;
      else if (existing.direction === 'return') existing.direction = 'out';
    }
    return;
  }
  if (!sector) throw new Error(`Unknown moving sector ${action.sectorId}`);
  // `startDelay` holds a plane still before its first stroke, which is how a staircase starts one
  // step at a time instead of raising every step in the same moment.
  state.sectorMotions.set(key, { ...action, origin: action.returnHeight ?? sector[action.surface], direction: 'out',
    waiting: 0, starting: Math.max(0, action.startDelay ?? 0) });
  // A moving plane makes its noise in its own sector, as GZDoom's `S_Sound(sector, …)` does.
  if (action.sound) soundEvent(state, action.sound, .7, sectorSoundPosition(state, action.sectorId));
}

export function advanceSectors(state, dt) {
  // A crushing ceiling hurts once a tic, the way `DCeiling::Tick` does. Charging the damage per
  // drawn frame made the same crusher four times as deadly at 144 fps as at 35.
  state.crushClock = (state.crushClock || 0) + dt * TIC;
  const wholeCrushTics = Math.floor(state.crushClock + 1e-6);
  const crushTics = Math.min(wholeCrushTics, MAX_CRUSH_TICS);
  state.crushClock -= wholeCrushTics;
  for (const [key, motion] of state.sectorMotions) {
    const sector = state.sectors.find(sector => sector.id === motion.sectorId);
    let remaining = dt;
    if (motion.starting > 0) {
      const held = Math.min(motion.starting, remaining);
      motion.starting -= held; remaining -= held;
      if (remaining <= 0) continue;
    }
    if (motion.waiting > 0) {
      const waited = Math.min(motion.waiting, remaining);
      motion.waiting -= waited; remaining -= waited;
      if (remaining <= 0) continue;
    }
    const old = sector[motion.surface], target = motion.direction === 'out' ? motion.height : motion.origin;
    // A crush-and-raise ceiling rises at half the speed it descends: GZDoom's `DCeiling` switches to
    // `m_Speed2` on the way up, which the crusher specials set to half of `speed`.
    const travel = motion.direction === 'out' ? motion.speed : (motion.returnSpeed ?? motion.speed);
    const next = old + Math.sign(target - old) * Math.min(Math.abs(target - old), travel * remaining);
    const occupants = [...state.entities.filter(entity => entity.type === 'enemy' && entity.health > 0), state.player]
      .filter(entity => sectorAt(state.sectors, entity.x, entity.y)?.id === sector.id);
    if (motion.surface === 'ceilingHeight' && next < old && occupants.some(entity => floorAt(state, entity) + entityHeight(entity) > next)) {
      // Any `crush` number — zero included — is a crusher that keeps pressing; only a plane with
      // no crush number backs off. GZDoom keeps the plane where it is and damages whatever it is
      // pressing on (`dsectoreffect.cpp` returns "crushed" instead of blocking).
      if (!(motion.crush >= 0)) { motion.direction = motion.direction === 'out' ? 'return' : 'out'; continue; }
      for (let tic = 0; tic < crushTics; tic++) {
        for (const entity of occupants) {
          if (!(floorAt(state, entity) + entityHeight(entity) > next)) continue;
          if (!(motion.crush > 0)) continue;
          state.crushHits ||= [];
          state.crushHits.push({ ...(entity === state.player || entity.type === 'player' ? { player: true } : { entityId: entity.id }), amount: motion.crush });
        }
      }
    }
    const ceiling = sector.ceilingHeight + (motion.moveCeiling ? next - old : 0);
    if (motion.surface === 'floorHeight' && next > old) {
      const pressed = occupants.filter(entity => Math.max(floorAt(state, entity), next) + entityHeight(entity) > ceiling);
      if (pressed.length) {
        // A floor crusher (`Floor_RaiseAndCrush`) presses like a ceiling one instead of stopping
        // under the first thing it meets; only a floor with no crush number backs off.
        if (!(motion.crush >= 0)) { motion.direction = motion.direction === 'out' ? 'return' : 'out'; continue; }
        if (motion.crush > 0) for (let tic = 0; tic < crushTics; tic++) {
          for (const entity of pressed) {
            state.crushHits ||= [];
            state.crushHits.push({ ...(entity === state.player || entity.type === 'player' ? { player: true } : { entityId: entity.id }), amount: motion.crush });
          }
        }
      }
    }
    sector[motion.surface] = next;
    if (motion.moveCeiling && motion.surface === 'floorHeight') sector.ceilingHeight = ceiling;
    if (next !== old) {
      state.worldRevision++;
      if (motion.surface === 'floorHeight') for (const entity of [...state.entities.filter(e => e.type !== 'player'), state.player]) {
        if (sectorAt(state.sectors, entity.x, entity.y)?.id !== sector.id) continue;
        const bottom = entity.z ?? old + (entity.elevation || 0);
        if (Math.abs(bottom - old) > 2 && bottom > next) continue;
        const z = bottom <= old + 2 ? bottom + next - old : next;
        if (entity === state.player) {
          entity.z = z;
          const playerEntity = state.entities.find(e => e.type === 'player');
          if (state.physics) state.physics.teleport(playerEntity.id, entity.x, entity.y, z);
          else playerEntity.z = z;
        } else {
          entity.z = z; state.physics?.teleport(entity.id, entity.x, entity.y, z);
        }
      }
    }
    if (next !== target) continue;
    // `bottomWait` is the pause at the end of the first stroke, where a crush-and-raise piston
    // reverses the instant it touches the floor; without it the two ends share one `wait`.
    if (motion.direction === 'out' && motion.returnMode !== 'stay') {
      motion.direction = 'return'; motion.waiting = motion.bottomWait ?? motion.wait;
    } else if (motion.returnMode === 'cycle') {
      motion.direction = 'out'; motion.waiting = motion.wait;
    } else state.sectorMotions.delete(key);
  }
}

const manual = new Map([[1, null], [26, 'blue'], [27, 'yellow'], [28, 'red'], [31, null], [32, 'blue'], [33, 'red'], [34, 'yellow'], [117, null], [118, null]]);
const doors = new Map([
  [2, ['cross', 'stay']], [3, ['cross', 'close']], [4, ['cross', 'return']], [16, ['cross', 'closeOpen']],
  [29, ['use', 'return']], [42, ['use', 'close']], [46, ['shoot', 'stay']], [50, ['use', 'close']], [61, ['use', 'stay']],
  [63, ['use', 'return']], [75, ['cross', 'close']], [76, ['cross', 'closeOpen']], [86, ['cross', 'stay']], [90, ['cross', 'return']],
  [103, ['use', 'stay']], [105, ['cross', 'return']], [106, ['cross', 'stay']], [107, ['cross', 'close']],
  [108, ['cross', 'return']], [109, ['cross', 'stay']], [110, ['cross', 'close']], [111, ['use', 'return']], [112, ['use', 'stay']],
  [113, ['use', 'close']], [114, ['use', 'return']], [115, ['use', 'stay']], [116, ['use', 'close']],
]);
const lifts = new Map([[10, 'cross'], [21, 'use'], [62, 'use'], [88, 'cross'], [120, 'cross'], [121, 'cross'], [122, 'use'], [123, 'use']]);
const floorLower = new Map([[19, 'cross'], [23, 'use'], [36, 'cross'], [37, 'cross'], [38, 'cross'], [45, 'use'], [60, 'use'], [70, 'use'], [71, 'use'], [82, 'cross'], [83, 'cross'], [84, 'cross'], [98, 'cross'], [102, 'use']]);
const floorRaise = new Map([[5, 'cross'], [18, 'use'], [24, 'shoot'], [30, 'cross'], [56, 'cross'], [58, 'cross'], [59, 'cross'], [64, 'use'], [65, 'use'], [69, 'use'], [91, 'cross'], [92, 'cross'], [93, 'cross'], [94, 'cross'], [96, 'cross'], [101, 'use'], [119, 'cross'], [128, 'cross'], [129, 'cross'], [130, 'cross'], [131, 'use'], [132, 'use']]);
const repeatable = new Set([1, 26, 27, 28, 42, 45, 46, 60, 61, 62, 63, 64, 65, 69, 70, 75, 76, 82, 83, 84, 86, 88, 90, 91, 92, 93, 94, 96, 98, 105, 106, 107, 114, 115, 116, 117, 120, 123, 128, 129, 132, 197]);

/**
 * Doom's line type as its own name spells it out: `W` walk-over, `S` press, `D` press, `G` shot,
 * and `1`/`R` for whether it can run again.
 *
 * `DOOM_SPECIAL_NAMES` carries the canonical name, which is also how Doom's own
 * `P_CrossSpecialLine`, `P_UseSpecialLine` and `P_ShootSpecialLine` dispatch, so the trigger and
 * its repeatability are read from the table rather than guessed from the height rules.
 */
function classicTrigger(special) {
  const match = /^([WSDG])([1R])\s/.exec(doomSpecialName(special) || '');
  if (!match) return null;
  return { mode: { W: 'cross', S: 'use', D: 'use', G: 'shoot' }[match[1]], repeat: match[2] === 'R' };
}

/**
 * Whether a classic line type can be triggered again — the `useAgain` Doom hands
 * `P_ChangeSwitchTexture`: the SR/WR/DR/GR forms repeat, the once-only forms are cleared.
 */
export function classicSpecialRepeats(special) {
  const trigger = classicTrigger(special);
  if (trigger) return trigger.repeat;
  const behaviour = doomSpecialBehaviour(special);
  return behaviour ? !behaviour.once : repeatable.has(special);
}

/** Whether a classic line type reacts to being pressed, which is what flips its switch. */
export function classicSpecialUses(special) {
  const trigger = classicTrigger(special);
  return trigger ? trigger.mode === 'use' : manual.has(special);
}

/** Whether a classic line type reacts to being shot. */
export function classicSpecialShoots(special) {
  const trigger = classicTrigger(special);
  if (trigger) return trigger.mode === 'shoot';
  // Boom's shot-activated exits (197 WR, 198 G1) are not in the classic name table.
  return special === 197 || special === 198;
}

export function classicSectorMover(special) {
  const effect = doomSpecialBehaviour(special)?.effect;
  if (manual.has(special) || doors.has(special) || effect?.kind === 'door')
    return { kind: 'door', local: manual.has(special) || Boolean(effect?.key) };
  if (lifts.has(special) || floorLower.has(special) || floorRaise.has(special) ||
    special === 53 || special === 87 || effect?.kind === 'floor' || effect?.kind === 'ceilingThenFloor')
    return { kind: 'elevator', local: false };
  return null;
}

/**
 * Whether the classic rule translator performs a Doom special. Reporting uses it
 * so a classic number is never judged against the Hexen table.
 */
export function classicSpecialSupported(special) {
  return manual.has(special) || doors.has(special) || lifts.has(special) || floorLower.has(special) ||
    floorRaise.has(special) || [53, 87, 11, 51, 52, 124, 197, 198].includes(special) ||
    Boolean(doomSpecialBehaviour(special));
}

/** The steps an ACS script a line starts can be written as, or null when it is bytecode. */
export function scriptSteps(project, script, wallId, scriptArgs = []) {
  const program = programFor(project);
  if (!program || script === undefined || script === null) return null;
  const entry = program.scripts.find(candidate => String(candidate.number) === String(script));
  if (!entry) return null;
  const rules = acsScriptStepRules(program, entry, { id: value => `linestep_${wallId}_${value}`,
    args: scriptArgs });
  if (!rules.length) return null;
  // The steps' timers are named after the script; each line gets its own, so two lines
  // running the same script do not share one clock.
  const rename = timer => typeof timer === 'string'
    ? timer.replace(/^acs_.*_step(\d+)$/, (_, step) => scriptTimer(wallId, Number(step))) : timer;
  return rules.map(rule => ({
    ...rule,
    actions: rule.actions.map(action => (action.type === 'startTimer' || action.type === 'clearTimer'
      ? { ...action, timer: rename(action.timer) } : action)),
    conditions: (rule.conditions || []).map(condition => (condition.timer
      ? { ...condition, timer: rename(condition.timer) } : condition)),
  }));
}

const scriptTimer = (wallId, index) => `acs_${wallId}_step${index + 1}`;

export function installWorldScripts(project, warnings) {
  const sheetId = project.eventSheets.find(sheet => sheet.name === 'World').id;
  const groupId = project.eventGroups.find(group => group.sheetId === sheetId).id;
  const used = new Set(project.events.map(event => event.id));
  let sequence = 0;
  function rule(name, condition, actions, extra = {}) {
    let id;
    do { id = `world_special_${sequence++}`; } while (used.has(id));
    used.add(id);
    project.events.push({ id, name, sheetId, groupId, enabled: true, once: false, condition, conditions: [], actions, ...extra });
    return id;
  }
  const unhandled = new Set();
  // UDMF and Hexen lines: their behaviour is already a table of specials, so each line
  // becomes the rule that runs its own special with its own arguments. The activation
  // modes the line carries become the rule's conditions, and the wall is marked so the
  // engine does not run the same line a second time.
  for (const wall of project.map.walls) {
    if (wall.specialFormat !== 'zdoom' || !wall.special) continue;
    const name = specialName(wall.special);
    if (!name) { unhandled.add(wall.special); continue; }
    const args = wall.args || (wall.tag ? [wall.tag, 0, 0, 0, 0] : []);
    // A line that starts an ACS script the decompiler understands carries the script's own
    // steps instead of the special: the flow of that line is then in the sheet, step by step.
    // `ACS_Execute(script, map, a, b, c)`: the three after the map are the script's arguments.
    const steps = wall.special === 80 || wall.special === 226
      ? scriptSteps(project, args[0], wall.id, args.slice(2)) : null;
    const modes = wall.activationModes?.length ? wall.activationModes : ['use'];
    for (const mode of modes) {
      const actions = steps?.length
        ? steps[0].actions
        : [{ type: 'runLineSpecial', special: wall.special, arg1: args[0] ?? 0, arg2: args[1] ?? 0,
          arg3: args[2] ?? 0, arg4: args[3] ?? 0, arg5: args[4] ?? 0, line: wall.id }];
      const parent = rule(`Linedef ${wall.id} / ${name}`.slice(0, 100), { type: 'wallActivated', wallId: wall.id, mode }, actions,
        { once: wall.repeatable !== true });
      if (!steps?.length) continue;
      // The steps after the first wait on the ones before them; the line's own rule is step 1.
      // A guard inside a step hangs under the rule for that step, so it is asked in order.
      const installed = new Map([[steps[0].id, parent]]);
      let stepNumber = 1;
      for (const step of steps.slice(1)) {
        const holder = step.parentId ? installed.get(step.parentId) : undefined;
        if (step.parentId) {
          // A guard whose step is not in the sheet cannot be attached; the script keeps its
          // own bytecode rule in that case, so this one is not skipped silently by accident.
          if (!holder) break;
          installed.set(step.id, rule(`Linedef ${wall.id} / ${name} (condition)`.slice(0, 100), step.condition,
            step.actions, { conditions: step.conditions, parentId: holder }));
          continue;
        }
        stepNumber++;
        installed.set(step.id, rule(`Linedef ${wall.id} / ${name} (step ${stepNumber})`.slice(0, 100),
          { type: 'timerExists', timer: scriptTimer(wall.id, stepNumber - 1) }, step.actions,
          { conditions: step.conditions }));
      }
    }
    wall.ruleActivated = true;
  }
  for (const wall of project.map.walls) {
    const special = wall.special || 0;
    if (!special) continue;
    // UDMF and Hexen-format lines carry Hexen special numbers with explicit
    // arguments and activation flags, so the runtime executes them directly
    // through the line-special table instead of generating a visual rule.
    if (wall.specialFormat === 'zdoom') continue;
    const classicExit = [11, 51, 52, 124, 197, 198].includes(special);
    if (classicExit) {
      const modes = [[52, 124].includes(special) ? 'cross' : [197, 198].includes(special) ? 'shoot' : 'use'];
      for (const mode of modes) rule(`Exit level / ${wall.id}`, { type: 'wallActivated', wallId: wall.id, mode },
        [{ type: 'finishLevel', exit: [51, 124, 198, 244].includes(special) ? 'secret' : 'normal' }], { once: true });
      continue;
    }
    const local = manual.has(special), door = doors.get(special), lift = lifts.get(special);
    const lower = floorLower.get(special), raise = floorRaise.get(special), perpetual = [53, 87].includes(special);
    const targets = local ? project.map.sectors.filter(sector => sector.id === wall.left?.sectorId)
      : project.map.sectors.filter(sector => wall.tag > 0 && sector.tag === wall.tag);
    if (!local && !door && !lift && !lower && !raise && !perpetual) {
      // Specials Doom defines but the height rules above do not cover: teleports,
      // key doors, crush ceilings, stairs and "raise and change" floors.
      const behaviour = doomSpecialBehaviour(special);
      // Doom's key doors open the sector behind the line itself; the rest act on
      // every sector carrying the line's tag.
      const classicTargets = behaviour?.effect.key
        ? project.map.sectors.filter(sector => sector.id === wall.left?.sectorId) : targets;
      if (behaviour && !classicTargets.length) {
        warnings.push(`Linedef ${wall.id} special ${special} (${doomSpecialName(special)}) has no target sector.`);
        continue;
      }
      const classic = behaviour && classicActions(project, wall, behaviour, classicTargets, warnings);
      if (!classic?.length) { unhandled.add(special); continue; }
      const classicCondition = { type: 'wallActivated', wallId: wall.id, mode: behaviour.mode };
      const classicName = `Linedef ${wall.id} / ${doomSpecialName(special) || `special ${special}`}`.slice(0, 100);
      if (behaviour.effect.key) {
        const parentId = rule(classicName, classicCondition, []);
        rule(`${classicName} / key`, { type: 'keyOwned', key: `${behaviour.effect.key}Card` }, classic,
          { parentId, conditionMode: 'or', conditions: [{ type: 'keyOwned', key: `${behaviour.effect.key}Skull` }] });
        rule(`${classicName} / locked`, { type: 'keyOwned', key: `${behaviour.effect.key}Card`, inverted: true },
          [{ type: 'showMessage', message: `You need the ${behaviour.effect.key} key.` }],
          { parentId, conditions: [{ type: 'keyOwned', key: `${behaviour.effect.key}Skull`, inverted: true }] });
      } else rule(classicName, classicCondition, classic, { once: behaviour.once });
      continue;
    }
    if (!targets.length) { warnings.push(`Linedef ${wall.id} special ${special} has no target sector.`); continue; }
    const actions = [];
    for (const sector of targets) {
      const adjacentIds = new Set(project.map.walls.filter(w => w.right?.sectorId === sector.id || w.left?.sectorId === sector.id)
        .flatMap(w => [w.right?.sectorId, w.left?.sectorId]).filter(id => id && id !== sector.id));
      const neighbors = project.map.sectors.filter(s => adjacentIds.has(s.id));
      if (!neighbors.length) continue;
      const ceiling = local || door;
      // Door_CloseWaitOpen's delay is octics; ordinary Door_Raise holds for 150 tics.
      const closing = door?.[1] === 'close' || door?.[1] === 'closeOpen';
      const closeOpen = door?.[1] === 'closeOpen';
      let height = ceiling ? closing ? sector.floorHeight : Math.min(...neighbors.map(s => s.ceilingHeight)) - 4
        : lower || lift || perpetual ? Math.min(sector.floorHeight, ...neighbors.map(s => s.floorHeight))
          : Math.min(...neighbors.map(s => s.floorHeight).filter(height => height > sector.floorHeight));
      if (lower && [19, 36, 45, 70, 71, 83, 98, 102].includes(special)) {
        height = Math.max(...neighbors.map(sector => sector.floorHeight));
        if ([36, 70, 71, 98].includes(special) && height !== sector.floorHeight) height += 8;
      }
      // `Floor_RaiseToLowestCeiling` in all its trigger flavours: 24 (G1) and 91 (WR) were missing
      // from the list, so those lines raised nothing and warned "no neighboring height".
      if (raise && [5, 24, 64, 91, 101].includes(special)) {
        height = Math.min(...neighbors.map(s => s.ceilingHeight), sector.ceilingHeight);
      }
      // `Floor_RaiseAndCrushDoom` (56/65/94) stops eight units short of the lowest ceiling and
      // presses what it meets; going to the ceiling itself sealed the sector and never crushed.
      if (raise && [56, 65, 94].includes(special)) {
        height = Math.min(...neighbors.map(s => s.ceilingHeight), sector.ceilingHeight) - 8;
      }
      if (raise && [58, 59, 92, 93].includes(special)) height = sector.floorHeight + 24;
      // `Floor_RaiseByTexture` (30/96) rises by the shortest lower texture on the lines around the
      // sector. Routed through the raise-to-nearest table it moved the floor to an arbitrary
      // neighbouring floor — or nowhere, when no neighbour is higher, which is what MAP15 and
      // MAP17's copies of the line did.
      if (raise && [30, 96].includes(special)) {
        const textures = project.map.walls.filter(wall => wall.left && wall.right &&
          (wall.left.sectorId === sector.id || wall.right.sectorId === sector.id))
          .flatMap(wall => [wall.left.lower, wall.right.lower]);
        const artwork = project.assets || [];
        const heights = artwork.filter(asset => textures.includes(asset.id) && asset.height > 0).map(asset => asset.height);
        height = sector.floorHeight + (heights.length ? Math.min(...heights)
          : artwork.find(asset => asset.height > 0)?.height ?? 0);
      }
      if (!Number.isFinite(height)) { warnings.push(`Linedef ${wall.id}: no neighboring height for special ${special}.`); continue; }
      actions.push({ type: 'moveSector', sectorId: sector.id, surface: ceiling ? 'ceilingHeight' : 'floorHeight', height,
        speed: classicPlaneSpeed(special, Boolean(ceiling)),
        wait: closeOpen ? 240 / 8 : ceiling ? 150 / 35 : 3,
        returnMode: perpetual ? 'cycle'
          : lift || closeOpen || local && [1, 26, 27, 28, 117].includes(special) || door?.[1] === 'return' ? 'return' : 'stay',
        ...(perpetual ? { returnHeight: Math.max(sector.floorHeight, ...neighbors.map(s => s.floorHeight)) } : {}),
        ...(raise && [56, 65, 94].includes(special) ? { crush: 10 } : {}),
        sound: ceiling ? 'DSDOROPN' : 'DSPSTART' });
    }
    if (!actions.length) continue;
    const condition = { type: 'wallActivated', wallId: wall.id, mode: local ? 'use' : door?.[0] || lift || lower || raise || 'cross' };
    const name = `Linedef ${wall.id} / ${local || door ? 'door' : lift || perpetual ? 'lift' : 'floor'} ${special}`;
    const key = manual.get(special);
    if (key) {
      const parentId = rule(name, condition, []);
      rule(`${name} / key`, { type: 'keyOwned', key: `${key}Card` }, actions,
        { parentId, conditionMode: 'or', conditions: [{ type: 'keyOwned', key: `${key}Skull` }] });
      rule(`${name} / locked`, { type: 'keyOwned', key: `${key}Card`, inverted: true },
        [{ type: 'showMessage', message: `You need the ${key} key.` }], { parentId, conditions: [{ type: 'keyOwned', key: `${key}Skull`, inverted: true }] });
    } else rule(name, condition, actions, { once: !repeatable.has(special) });
  }
  if (unhandled.size) {
    const named = [...unhandled].sort((a, b) => a - b)
      .map(special => `${special} ${doomSpecialName(special) || 'Boom/ZDoom extension'}`);
    warnings.push(`Linedef specials not yet translated into visual rules: ${named.join(', ')}.`);
  }
  return { unhandled, performed: new Set(project.map.walls.map(wall => wall.special || 0).filter(Boolean)) };
}

/**
 * Turns one classic special the height tables do not cover into rule actions.
 * Targets are resolved at import because a Doom teleport destination and a stair
 * run are fixed geometry, not runtime state.
 */
// GZDoom's `wadsrc/static/xlat`: P_SLOW and F_SLOW are 1 unit a tic, P_NORMAL, F_NORMAL and the
// door's VDOORSPEED are 2, P_FAST and F_FAST are 4, and D_FAST is 8 — at the engine's 35 tics a
// second, 35, 70, 140 and 280 units a second. Every plane used to get 35, so a fast lift or a
// fast floor crawled at a quarter speed and only slow floors looked right.
const SLOW = 35, NORMAL = 70, FAST = 140, DOOR_FAST = 280;
function classicPlaneSpeed(special, ceiling) {
  if (special >= 120 && special <= 123) return DOOR_FAST; // P_TURBO lifts
  if (special >= 105 && special <= 118) return DOOR_FAST; // D_FAST doors
  if ([10, 21, 62, 88].includes(special)) return FAST;    // P_FAST lifts
  // F_FAST floors: the fast "lower to highest" pair, its two repeats, and the four
  // "raise to nearest" variants that name the fast floor speed in the xlat table.
  if ([36, 70, 71, 98, 129, 130, 131, 132].includes(special)) return FAST;
  return ceiling ? NORMAL : SLOW;
}

function classicActions(project, wall, behaviour, targets, warnings) {
  const effect = behaviour.effect;
  if (effect.kind === 'teleport') {
    if (!targets.length) { warnings.push(`Linedef ${wall.id} special ${wall.special}: teleport has no destination sector.`); return []; }
    // A tag may be carried by several sectors; the destination is in whichever of them holds a
    // marker, exactly as GZDoom searches them.
    let landing = null;
    for (const destination of targets) {
      landing = teleportLanding(project, destination);
      if (landing) break;
    }
    if (!landing) {
      warnings.push(`Linedef ${wall.id} special ${wall.special} (tag ${wall.tag}) has no teleport destination thing in its sector, so it does nothing — as in Doom.`);
      return [];
    }
    return [{ type: 'teleport', x: landing.x, y: landing.y, z: landing.z, angle: landing.angle }];
  }
  if (effect.kind === 'door') {
    return targets.map(sector => {
      const neighbours = neighbouringSectors(project, sector);
      const open = neighbours.length ? Math.min(...neighbours.map(s => s.ceilingHeight)) - 4 : sector.ceilingHeight + 64;
      return { type: 'moveSector', sectorId: sector.id, surface: 'ceilingHeight', height: open,
        speed: effect.speed || 280, wait: 0, returnMode: 'stay', sound: 'DSDOROPN' };
    });
  }
  if (effect.kind === 'stairs') {
    // Stairs climb away from the line, one step per tagged sector, so the step
    // closest to the activating line rises first.
    const ordered = [...targets].sort((a, b) => stairDistance(project, wall, a) - stairDistance(project, wall, b));
    const base = Math.min(...targets.map(sector => sector.floorHeight));
    return ordered.map((sector, index) => ({ type: 'moveSector', sectorId: sector.id, surface: 'floorHeight',
      height: base + effect.step * (index + 1), speed: effect.speed || 8.75, wait: 0, returnMode: 'stay', sound: 'DSPSTART' }));
  }
  const actions = [];
  for (const sector of targets) {
    // An isolated target sector (a switch dummy, say) still crushes between its
    // own floor and ceiling instead of being skipped.
    const neighbours = neighbouringSectors(project, sector);
    const heights = neighbours.length ? neighbours : [sector];
    if (effect.kind === 'ceiling' || effect.kind === 'ceilingThenFloor') {
      const target = effect.target === 'floor' ? sector.floorHeight
        : effect.target === 'highest' ? Math.max(...heights.map(s => s.ceilingHeight))
          : Math.min(...heights.map(s => s.ceilingHeight)) - 4;
      // Doom's ceiling speed is CEILSPEED, one unit a tic; the fast crusher of line 6 names its own.
      actions.push({ type: 'moveSector', sectorId: sector.id, surface: 'ceilingHeight', height: target,
        speed: effect.speed || 35, wait: effect.wait || 0, returnMode: effect.cycle ? 'cycle' : 'stay',
        ...(effect.cycle ? { returnSpeed: (effect.speed || 35) / 2 } : {}),
        ...(effect.cycle ? { returnHeight: Math.max(sector.ceilingHeight, ...heights.map(s => s.ceilingHeight)) } : {}),
        ...(effect.bottomWait !== undefined ? { bottomWait: effect.bottomWait } : {}),
        // `crush: 0` is a crusher that presses without damage (classic 44/72), so the number's
        // presence decides, not its truthiness — a truthy test dropped it and those ceilings backed
        // off the first thing they met.
        ...(effect.crush !== undefined ? { crush: effect.crush } : {}),
        sound: 'DSDOROPN' });
    }
    if (effect.kind === 'floor' || effect.kind === 'ceilingThenFloor') {
      // "Nearest" here means the next higher neighbouring floor: Doom's raise-to-next
      // specials skip a neighbour below the sector and never lower it instead.
      const target = effect.by ? sector.floorHeight + effect.by
        : effect.target === 'nearest' ? Math.min(...heights.map(s => s.floorHeight).filter(height => height > sector.floorHeight))
          : Math.min(...heights.map(s => s.ceilingHeight));
      if (Number.isFinite(target)) actions.push({ type: 'moveSector', sectorId: sector.id, surface: 'floorHeight', height: target,
        speed: effect.speed || 35, wait: 0, returnMode: 'stay', sound: 'DSPSTART' });
    }
  }
  return actions;
}

/** Stairs are built outward from the activating line, so distance orders them.
 * Shared with `line-specials.js`: a Hexen stair special measures the same distance. */
export function stairDistance(project, wall, sector) {
  const a = project.map.vertices.find(vertex => vertex.id === wall?.a);
  const b = project.map.vertices.find(vertex => vertex.id === wall?.b);
  if (!a || !b) return 0;
  const centre = sectorCentre(project, sector);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  return Math.hypot(centre.x - mx, centre.y - my);
}

/** A sector's middle, from the vertices of the lines that bound it.
 *
 * `sector.bounds` exists only on the copies the running level builds, so measuring from it put
 * every project sector at (0,0): the sort above was a no-op and a staircase rose in project-array
 * order, which on MAP27's two-step stair made the second step lower than the first.
 */
const sectorCentres = new WeakMap();
function sectorCentre(project, sector) {
  let cache = sectorCentres.get(project.map);
  if (!cache) { cache = new Map(); sectorCentres.set(project.map, cache); }
  const known = cache.get(sector.id);
  if (known) return known;
  const vertices = new Map((project.map.vertices || []).map(vertex => [vertex.id, vertex]));
  let sumX = 0, sumY = 0, count = 0;
  for (const wall of project.map.walls || []) {
    if (wall.right?.sectorId !== sector.id && wall.left?.sectorId !== sector.id) continue;
    for (const id of [wall.a, wall.b]) {
      const vertex = vertices.get(id);
      if (!vertex) continue;
      sumX += vertex.x; sumY += vertex.y; count++;
    }
  }
  const centre = count ? { x: sumX / count, y: sumY / count } : { x: 0, y: 0 };
  cache.set(sector.id, centre);
  return centre;
}

/** Sectors sharing a two-sided line with this one. */
function neighbouringSectors(project, sector) {
  const ids = new Set();
  for (const wall of project.map.walls) {
    const front = wall.right?.sectorId, back = wall.left?.sectorId;
    if (front === sector.id && back) ids.add(back);
    else if (back === sector.id && front) ids.add(front);
  }
  return project.map.sectors.filter(candidate => ids.has(candidate.id));
}

/** The teleport landing spot a tagged sector holds, or its centre. */
const landingGeometry = new WeakMap();
/**
 * Where a Doom teleport line puts the player: the `TeleportDest` (thing 14) standing *inside* the
 * sector its tag names.
 *
 * The marker used to be found by the sector's bounding box, which also covers the sector's
 * neighbours: on MAP03 all twelve teleporters, whose tags name four different rooms, resolved to
 * the same marker, and the rest of the campaign was the same. A sector with no marker has no
 * destination at all — Doom does nothing there, and neither do we.
 */
export function teleportLanding(project, sector) {
  let geometry = landingGeometry.get(project);
  if (!geometry) { geometry = sectorGeometry(project || { map: { vertices: [], walls: [] } }); landingGeometry.set(project, geometry); }
  const marker = (project?.map.entities || []).find(entity => entity.doomType === 14 &&
    sectorAt(geometry, entity.x, entity.y)?.id === sector.id);
  // Positions are where the feet go: a teleported thing lands on the destination floor.
  return marker ? { x: marker.x, y: marker.y, z: sector.floorHeight, angle: marker.angle ?? 0 } : null;
}
