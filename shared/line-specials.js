/**
 * Hexen/ZDoom linedef specials.
 *
 * Classic Doom maps number their line types 1-141 and the importer translates
 * them into visual rules. UDMF and Hexen-format maps instead use the Hexen
 * special table (and scripts call the same table through ACS), so this module is
 * the one place that turns a special number plus its arguments into engine
 * actions: doors, platforms, floors, ceilings, lights, teleports, thing
 * manipulation, level exits, and the ACS entry points.
 */

import { startWaggle } from './plane-motion.js';
import { moveSector, classicSpecialSupported, sectorMotionAllowed, stairDistance } from './world-motion.js';
import { resetMomentum } from './player-motion.js';
import { doomSpecialName } from './doom-specials.js';
import { damagePlayer, floorAt, sectorFloorAt, soundEvent } from './combat.js';
import { sectorAt } from './sectors.js';
import { actorOf, hurtActor, registerSpecialExecutor } from './actor-runtime.js';

/** Every special's name in GZDoom's numbering, which is what UDMF and Hexen maps use. */
export const SPECIAL_NAMES = [
   'NOP', 'NOP', 'Polyobj_RotateLeft', 'Polyobj_RotateRight', 'Polyobj_Move', 'NOP', 'Polyobj_MoveTimes8',
  'Polyobj_DoorSwing', 'Polyobj_DoorSlide', 'NOP', 'Door_Close', 'Door_Open', 'Door_Raise',
  'Door_LockedRaise', 'Door_Animated', 'Autosave', 'NOP', 'Thing_Raise', 'StartConversation', 'Thing_Stop',
  'Floor_LowerByValue', 'Floor_LowerToLowest', 'Floor_LowerToNearest', 'Floor_RaiseByValue',
  'Floor_RaiseToHighest', 'Floor_RaiseToNearest', 'Stairs_BuildDown', 'Stairs_BuildUp', 'Floor_RaiseAndCrush',
  'Pillar_Build', 'Pillar_Open', 'Stairs_BuildDownSync', 'Stairs_BuildUpSync', 'ForceField',
  'ClearForceField', 'Floor_RaiseByValueTimes8', 'Floor_LowerByValueTimes8', 'Floor_MoveToValue',
  'Ceiling_Waggle', 'Teleport_ZombieChanger', 'Ceiling_LowerByValue', 'Ceiling_RaiseByValue',
  'Ceiling_CrushAndRaise', 'Ceiling_LowerAndCrush', 'Ceiling_CrushStop', 'Ceiling_CrushRaiseAndStay',
  'Floor_CrushStop', 'Ceiling_MoveToValue', 'NOP', 'GlassBreak', 'NOP', 'Sector_SetLink', 'Scroll_Wall',
  'Line_SetTextureOffset', 'Sector_ChangeFlags', 'Line_SetBlocking', 'Line_SetTextureScale', 'NOP', 'NOP',
  'Polyobj_OR_MoveToSpot', 'Plat_PerpetualRaise', 'Plat_Stop', 'Plat_DownWaitUpStay', 'Plat_DownByValue',
  'Plat_UpWaitDownStay', 'Plat_UpByValue', 'Floor_LowerInstant', 'Floor_RaiseInstant',
  'Floor_MoveToValueTimes8', 'Ceiling_MoveToValueTimes8', 'Teleport', 'Teleport_NoFog', 'ThrustThing',
  'DamageThing', 'Teleport_NewMap', 'Teleport_EndGame', 'TeleportOther', 'TeleportGroup', 'TeleportInSector',
  'Thing_SetConversation', 'ACS_Execute', 'ACS_Suspend', 'ACS_Terminate', 'ACS_LockedExecute',
  'ACS_ExecuteWithResult', 'ACS_LockedExecuteDoor', 'Polyobj_MoveToSpot', 'Polyobj_Stop', 'Polyobj_MoveTo',
  'Polyobj_OR_MoveTo', 'Polyobj_OR_RotateLeft', 'Polyobj_OR_RotateRight', 'Polyobj_OR_Move',
  'Polyobj_OR_MoveTimes8', 'Pillar_BuildAndCrush', 'FloorAndCeiling_LowerByValue',
  'FloorAndCeiling_RaiseByValue', 'Ceiling_LowerAndCrushDist', 'Sector_SetTranslucent',
  'Floor_RaiseAndCrushDoom', 'NOP', 'NOP', 'NOP', 'NOP', 'Ceiling_CrushAndRaiseSilentDist', 'Door_WaitRaise',
  'Door_WaitClose', 'Line_SetPortalTarget', 'NOP', 'Light_ForceLightning', 'Light_RaiseByValue',
  'Light_LowerByValue', 'Light_ChangeToValue', 'Light_Fade', 'Light_Glow', 'Light_Flicker', 'Light_Strobe',
  'Light_Stop', 'NOP', 'Thing_Damage', 'Radius_Quake', 'NOP', 'NOP', 'NOP', 'NOP', 'Thing_Move', 'NOP',
  'Thing_SetSpecial', 'ThrustThingZ', 'UsePuzzleItem', 'Thing_Activate', 'Thing_Deactivate', 'Thing_Remove',
  'Thing_Destroy', 'Thing_Projectile', 'Thing_Spawn', 'Thing_ProjectileGravity', 'Thing_SpawnNoFog',
  'Floor_Waggle', 'Thing_SpawnFacing', 'Sector_ChangeSound', 'NOP', 'NOP', 'NOP', 'NOP', 'NOP', 'NOP', 'NOP',
  'NOP', 'NOP', 'Line_SetHealth', 'Sector_SetHealth', 'NOP', 'NOP', 'Teleport_NoStop', 'NOP', 'NOP',
  'SetGlobalFogParameter', 'FS_Execute', 'Sector_SetPlaneReflection', 'NOP', 'NOP', 'NOP', 'NOP', 'NOP',
  'NOP', 'NOP', 'NOP', 'Ceiling_CrushAndRaiseDist', 'Generic_Crusher2', 'Sector_SetCeilingScale2',
  'Sector_SetFloorScale2', 'Plat_UpNearestWaitDownStay', 'NoiseAlert', 'SendToCommunicator',
  'Thing_ProjectileIntercept', 'Thing_ChangeTID', 'Thing_Hate', 'Thing_ProjectileAimed', 'ChangeSkill',
  'Thing_SetTranslation', 'NOP', 'NOP', 'Line_AlignCeiling', 'Line_AlignFloor', 'Sector_SetRotation',
  'Sector_SetCeilingPanning', 'Sector_SetFloorPanning', 'Sector_SetCeilingScale', 'Sector_SetFloorScale',
  'NOP', 'SetPlayerProperty', 'Ceiling_LowerToHighestFloor', 'Ceiling_LowerInstant', 'Ceiling_RaiseInstant',
  'Ceiling_CrushRaiseAndStayA', 'Ceiling_CrushAndRaiseA', 'Ceiling_CrushAndRaiseSilentA',
  'Ceiling_RaiseByValueTimes8', 'Ceiling_LowerByValueTimes8', 'Generic_Floor', 'Generic_Ceiling',
  'Generic_Door', 'Generic_Lift', 'Generic_Stairs', 'Generic_Crusher', 'Plat_DownWaitUpStayLip',
  'Plat_PerpetualRaiseLip', 'TranslucentLine', 'NOP', 'NOP', 'NOP', 'Sector_SetColor', 'Sector_SetFade',
  'Sector_SetDamage', 'Teleport_Line', 'Sector_SetGravity', 'Stairs_BuildUpDoom', 'Sector_SetWind',
  'Sector_SetFriction', 'Sector_SetCurrent', 'Scroll_Texture_Both', 'NOP', 'Scroll_Floor', 'Scroll_Ceiling',
  'NOP', 'ACS_ExecuteAlways', 'PointPush_SetForce', 'Plat_RaiseAndStayTx0', 'Thing_SetGoal',
  'Plat_UpByValueStayTx', 'Plat_ToggleCeiling', 'Light_StrobeDoom', 'Light_MinNeighbor', 'Light_MaxNeighbor',
  'Floor_TransferTrigger', 'Floor_TransferNumeric', 'ChangeCamera', 'Floor_RaiseToLowestCeiling',
  'Floor_RaiseByValueTxTy', 'Floor_RaiseByTexture', 'Floor_LowerToLowestTxTy', 'Floor_LowerToHighest',
  'Exit_Normal', 'Exit_Secret', 'Elevator_RaiseToNearest', 'Elevator_MoveToFloor', 'Elevator_LowerToNearest',
  'HealThing', 'Door_CloseWaitOpen', 'Floor_Donut', 'FloorAndCeiling_LowerRaise', 'Ceiling_RaiseToNearest',
  'Ceiling_LowerToLowest', 'Ceiling_LowerToFloor', 'Ceiling_CrushRaiseAndStaySilA', 'Floor_LowerToHighestEE',
  'Floor_RaiseToLowest', 'Floor_LowerToLowestCeiling', 'Floor_RaiseToCeiling', 'Floor_ToCeilingInstant',
  'Floor_LowerByTexture', 'Ceiling_RaiseToHighest', 'Ceiling_ToHighestInstant', 'Ceiling_LowerToNearest',
  'Ceiling_RaiseToLowest', 'Ceiling_RaiseToHighestFloor', 'Ceiling_ToFloorInstant', 'Ceiling_RaiseByTexture',
  'Ceiling_LowerByTexture', 'Stairs_BuildDownDoom', 'Stairs_BuildUpDoomSync', 'Stairs_BuildDownDoomSync',
  'Stairs_BuildUpDoomCrush', 'Door_AnimatedClose', 'Floor_Stop', 'Ceiling_Stop', 'Sector_SetFloorGlow',
  'Sector_SetCeilingGlow', 'Floor_MoveToValueAndCrush', 'Ceiling_MoveToValueAndCrush', 'Line_SetAutomapFlags',
  'Line_SetAutomapStyle', 'Polyobj_StopSound', 'Generic_CrusherDist',
];

/**
 * A special's name in the numbering of the map it came from. UDMF and Hexen maps
 * use GZDoom's table; binary Doom maps use Doom's own, where the same number means
 * something else entirely.
 */
export function specialName(special, format = 'zdoom') {
  if (format === 'classic') return doomSpecialName(special) || 'Boom/ZDoom extension';
  return SPECIAL_NAMES[special] || `special ${special}`;
}

/** `19 W1 Floor Lower to Lowest` for reports, with the format's own numbering. */
export function specialLabel(special, format = 'zdoom') {
  return `${special} ${specialName(special, format)}`;
}

/**
 * Specials that are defined as "do nothing" in GZDoom's own table.
 *
 * 100-103 are deliberately absent: those slots hold `LS_NOP` placeholders commented
 * `Scroll_Texture_Left/Right/Up/Down`, but the map loader turns them into real wall scrollers
 * (`maploader/specials.cpp`: `args[0] / 64` units per tic on the front sidedef) before the
 * special table is ever consulted. Treating them as no-ops left every one of Lullaby's 78
 * mountain walls standing still while GZDoom's slid past the camera.
 */
const NOP_SPECIALS = new Set([0, 1, 5, 9, 16, 48, 50, 57, 58, 108, 118, 121, 122, 123, 124, 126,
  141, 142, 143, 144, 145, 146, 147, 148, 149, 152, 153, 155, 156, 160, 161, 162, 163, 164, 165, 166, 167, 181, 182,
  190, 209, 210, 211, 222, 225]);

/** Specials this runtime performs; used for import warnings and the editor. */
export const SUPPORTED_SPECIALS = new Set([
  10, 11, 12, 13, 20, 21, 22, 23, 24, 25, 26, 27, 28, 31, 32, 35, 36, 37, 38, 40, 41, 42, 43, 44, 45, 47, 53, 55, 60, 61,
  // Boom's wall scrollers: the plane is drawn with a moving texture coordinate.
  100, 101, 102, 103,
  62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 73, 74, 75, 80, 81, 82, 83, 84, 85, 95, 96, 99, 105, 106, 109, 110, 111,
  112, 113, 117, 119, 125, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 192, 196, 202, 206, 214, 226,
  228, 230,
  195, 203, 231, 233, 234, 237, 238, 241, 243, 244, 245, 246, 247, 248, 249, 251, 252, 253, 254, 255, 257, 258, 259,
  ...NOP_SPECIALS,
]);

const TIC = 35;
// Classic Doom maps carry no arguments, so their movement uses Doom's own constants:
// VDOORSPEED is 2 units per tic, VFLOORSPEED is 4, and VDOORWAIT holds a door open
// for 150 tics.
const CLASSIC_DOOR_SPEED = 2, CLASSIC_PLANE_SPEED = 4, CLASSIC_DOOR_WAIT = 150 / TIC;

function liveSector(state, id) {
  return state.sectors.find(sector => sector.id === id);
}

function taggedSectors(state, tag) {
  return state.sectors.filter(sector => sector.tag === tag);
}

/** Sector ids that share a boundary with `sectorId`, ignoring self-references. */
function neighbourIds(project, sectorId) {
  const ids = new Set();
  for (const wall of project.map.walls) {
    const front = wall.right?.sectorId, back = wall.left?.sectorId;
    if (front === sectorId && back && back !== sectorId) ids.add(back);
    else if (back === sectorId && front && front !== sectorId) ids.add(front);
  }
  return [...ids];
}

function planeHeights(state, project, sector, surface) {
  const heights = neighbourIds(project, sector.id).map(id => liveSector(state, id))
    .filter(Boolean).map(neighbour => neighbour[surface]);
  return heights;
}

/** Starts a plane motion, converting Doom's units-per-tic into the engine's per-second speed. */
function movePlane(state, sector, surface, target, speedTics,
  { wait = 0, returnMode = 'stay', sound, startDelay = 0, returnSpeedTics, crush } = {}) {
  const current = sector[surface];
  if (!Number.isFinite(target) || Math.abs(target - current) < 0.5) return false;
  // SPEED(a) in GZDoom is `a/8` units a tic with no floor: a speed of 0 builds a plane that never
  // moves, and speeds below 8 keep their own pace instead of all running at a whole unit a tic.
  if (!(speedTics > 0)) return false;
  moveSector(state, {
    sectorId: sector.id, surface, height: target, speed: speedTics * TIC,
    wait, returnMode, sound, returnHeight: current, ...(startDelay ? { startDelay } : {}),
    ...(returnSpeedTics > 0 ? { returnSpeed: returnSpeedTics * TIC } : {}),
    // A crusher is a plane that presses instead of backing off, and zero is a crusher that
    // presses without hurting (`Ceiling_CrushAndRaise(tag, speed, 0)`), which is why the presence
    // of the number decides rather than its truthiness.
    ...(Number.isFinite(crush) ? { crush: Math.max(0, crush) } : {}),
  });
  return true;
}

function targetFor(kind, sector, surface, others, amount) {
  switch (kind) {
    case 'byValue': return sector[surface] + amount;
    case 'toHighest': return Math.max(sector[surface], ...others);
    case 'toLowest': return Math.min(sector[surface], ...others);
    case 'toNearestUp': {
      const higher = others.filter(height => height > sector[surface]);
      return higher.length ? Math.min(...higher) : sector[surface];
    }
    case 'toNearestDown': {
      const lower = others.filter(height => height < sector[surface]);
      return lower.length ? Math.max(...lower) : sector[surface];
    }
    default: return sector[surface];
  }
}

export function sectorPlaneTarget(project, sectors, sector, surface, kind, amount = 0) {
  const others = planeHeights({ sectors }, project, sector, surface);
  return targetFor(kind, sector, surface, others, amount);
}

function doorTarget(state, project, sector) {
  const ceilings = planeHeights(state, project, sector, 'ceilingHeight');
  return ceilings.length ? Math.min(...ceilings) - 4 : sector.ceilingHeight + 128;
}

function floorLowest(state, project, sector) {
  const floors = planeHeights(state, project, sector, 'floorHeight');
  return floors.length ? Math.min(...floors) : sector.floorHeight;
}

function damageActor(project, state, entity, amount, options) {
  if (!entity || !(amount > 0)) return false;
  if (entity.type === 'player' || entity === state.player) {
    // The player is hurt the way anything else hurts them: armour takes its share and an
    // invulnerability sphere absorbs the hit. Writing health directly ignored both.
    damagePlayer(state, amount);
    return true;
  }
  if (entity.type === 'enemy') {
    // Monsters are hurt the way a shot hurts them, so a kill leaves a corpse that does not block.
    if (!hurtActor(project, state, entity, amount)) return false;
    if (!entity.health) options.onDeath?.(entity);
    return true;
  }
  if (entity.health === undefined) return false;
  entity.health = Math.max(0, entity.health - amount);
  if (!entity.health) options.onDeath?.(entity);
  return true;
}

const TELEFRAG_DAMAGE = 1000000;

/**
 * GZDoom's `P_GiveBody` / HealThing: health rises toward `limit` but never past it, and a
 * thing already at or above the limit is left alone. Monsters heal up to their spawn health.
 */
function healThing(project, state, entity, amount, limit) {
  if (!entity || !(amount > 0)) return false;
  if (entity.type === 'player') {
    const stats = state.playerStats;
    const max = limit || stats.healthMax || 100;
    if (stats.health < max) stats.health = Math.min(max, stats.health + amount);
    state.feedback.health = stats.health;
    return true;
  }
  if (!(entity.health > 0)) return false;
  const max = actorOf(project, entity)?.health ?? entity.spawnHealth ?? entity.health;
  if (entity.health < max) entity.health = Math.min(max, entity.health + amount);
  return true;
}

function actorByTid(state, tid, activator) {
  if (!tid) return activator === 'player' ? null : state.entities.find(entity => entity.tid === tid) || null;
  return state.entities.find(entity => entity.tid === tid) || null;
}

function actorsByTid(state, tid) {
  return tid ? state.entities.filter(entity => entity.tid === tid) : [];
}

function teleportTo(state, sector) {
  // Doom puts the arriving thing on a "teleport destination" marker (thing 14) standing inside
  // the sector its tag names, and does nothing at all when that sector holds none. The middle of
  // the sector is not a destination: a sector's bounding box also covers its neighbours, and the
  // centre of an L-shaped room is often inside a wall — which is how a teleporter could leave the
  // player outside the level. Positions are where the feet go.
  const marker = state.entities.find(entity => entity.doomType === 14 &&
    sectorAt(state.sectors, entity.x, entity.y)?.id === sector.id);
  return marker ? { x: marker.x, y: marker.y, z: floorAt(state, marker), angle: marker.angle } : null;
}

const TELEPORT_DESTINATIONS = new Set([14, 9043, 9044]);

/**
 * Where `Teleport`/`Teleport_NoFog` send a thing: the destination with `tid` (restricted to
 * sectors tagged `tag` when one is given), or with no tid, a marker in the tagged sectors.
 */
export function teleportDestination(state, tid, tag) {
  const inTag = entity => !tag || sectorAt(state.sectors, entity.x, entity.y)?.tag === tag;
  if (tid) {
    const named = state.entities.filter(entity => entity.tid === tid && inTag(entity));
    const spot = named.find(entity => TELEPORT_DESTINATIONS.has(entity.doomType)) || named[0];
    // Only a TeleportDest2 keeps the height it was placed at; every other spot lands on the floor.
    return spot ? { x: spot.x, y: spot.y, z: spot.doomType === 9044 ? floorAt(state, spot) : sectorFloorAt(state, spot),
      angle: spot.angle } : null;
  }
  if (!tag) return null;
  // GZDoom walks every sector carrying the tag and takes the first destination it meets, so a
  // tag shared by several sectors works as long as one of them holds the marker. Only looking at
  // the first sector made MAP20's tag-28 teleporter do nothing at all.
  for (const sector of state.sectors) {
    if (sector.tag !== tag) continue;
    const landing = teleportTo(state, sector);
    if (landing) return landing;
  }
  return null;
}

/** The thing a special acts on when it names none: the activating thing, or the player. */
function activatorThing(state, activator) {
  if (!activator || activator === 'player') return { type: 'player', id: 'player' };
  return state.entities.find(entity => entity.id === activator) || null;
}

function placeThing(state, entity, position, { keepMomentum = false } = {}) {
  entity.x = position.x; entity.y = position.y;
  if (entity.type === 'player') {
    state.player.x = position.x; state.player.y = position.y;
    if (!keepMomentum) resetMomentum(state);
    const playerEntity = state.entities.find(other => other.type === 'player');
    if (state.physics && playerEntity) state.physics.teleport(playerEntity.id, position.x, position.y, position.z);
    else if (playerEntity) playerEntity.z = position.z;
    state.player.z = position.z;
    return;
  }
  entity.z = position.z;
  state.physics?.teleport(entity.id, position.x, position.y, position.z);
}

/**
 * Doom plays the teleport sound at the *destination* (`P_Teleport` sounds the fog thing there),
 * so it carries the landing place; without one it was heard at full volume from everywhere.
 */
function teleportSound(state, position) {
  soundEvent(state, 'DSTELEPT', .7, position);
}

registerSpecialExecutor(executeSpecial);

/**
 * Runs a line special. Returns the special's result value, which only
 * `ACS_ExecuteWithResult` actually consumes.
 */
export function executeSpecial(project, state, special, rawArgs = [], options = {}) {
  if (!special) return 0;
  const args = [0, 1, 2, 3, 4].map(index => Number(rawArgs[index]) | 0);
  const [arg1, arg2, arg3, arg4, arg5] = args;
  const scripts = options.scripts;
  let sectors = arg1 ? taggedSectors(state, arg1) : [];
  // Callers name the line by id or hand over the wall itself; both find the same line.
  const lineId = options.line && typeof options.line === 'object' ? options.line.id : options.line;
  const line = lineId ? project.map.walls.find(wall => wall.id === lineId) || null : null;
  // GZDoom converts every special's numbers before using them: SPEED(a) is a/8 units
  // per tic, TICS(a) is a tics and OCTICS(a) is a/8 seconds. Reading the raw argument
  // as units per tic made every door and lift eight times too fast, which is why a
  // 120-unit door snapped open in two frames.
  const zdoom = (options.format || line?.specialFormat) === 'zdoom';
  // GZDoom's `GetSectorTagIterator(tag, line)` reads a tag of 0 as "the sector behind the
  // activating line", and every special that moves a plane asks for its sectors that way. Using it
  // only for doors left a tag-0 lift, floor or ceiling special doing nothing at all.
  if (zdoom && !arg1 && /^(Door_|Generic_Door|Plat_|Elevator_|Generic_Lift|Floor_|Ceiling_|Generic_Floor|Generic_Ceiling|Generic_Crusher|Stairs_)/.test(specialName(special) || '')) {
    const back = liveSector(state, line?.left?.sectorId);
    if (back) sectors = [back];
  }
  const doorSpeed = zdoom ? arg2 / 8 : CLASSIC_DOOR_SPEED;
  const planeSpeed = zdoom ? arg2 / 8 : CLASSIC_PLANE_SPEED;
  const waitTics = value => Math.max(0, value || 0) / TIC;
  const waitOctics = value => Math.max(0, value || 0) / 8;
  const speed = doorSpeed;
  const floorToCeilings = (target, extra = {}) => {
    let moved = 0;
    for (const sector of sectors) {
      const height = target(sector, planeHeights(state, project, sector, 'ceilingHeight'));
      if (Number.isFinite(height) && movePlane(state, sector, 'floorHeight', height, planeSpeed, { sound: 'DSPSTART', ...extra })) moved++;
    }
    return moved;
  };
  const planes = (kind, surface, amount, extra = {}) => {
    let moved = 0;
    for (const sector of sectors) {
      const others = planeHeights(state, project, sector, surface);
      const target = kind === 'absolute' ? amount : targetFor(kind, sector, surface, others, amount);
      if (movePlane(state, sector, surface, target, planeSpeed, extra)) moved++;
    }
    return moved;
  };

  switch (special) {
    case 10: // Door_Close
      for (const sector of sectors) movePlane(state, sector, 'ceilingHeight', sector.floorHeight, speed, { sound: 'DSDORCLS' });
      return 1;
    case 11: // Door_Open
      for (const sector of sectors) movePlane(state, sector, 'ceilingHeight', doorTarget(state, project, sector), speed, { sound: 'DSDOROPN' });
      return 1;
    case 105: // Door_WaitRaise (tag, speed, delay, wait, lighttag)
      // The fourth argument is how long the door stays shut *before* it rises, and it stays open
      // afterwards; read as a stand-open time it opened at once and then closed again.
      for (const sector of sectors) {
        movePlane(state, sector, 'ceilingHeight', doorTarget(state, project, sector), speed,
          { wait: 0, returnMode: 'stay', startDelay: Math.max(0, arg4 || 0) / TIC, sound: 'DSDOROPN' });
      }
      return 1;
    case 12: case 13: // Door_Raise / LockedRaise (tag, speed, delay, lock)
      if (special === 13 && options.activator === 'player' && !hasLockKey(project, state, arg4)) {
        options.message?.('You need a key to open this door.');
        return 0;
      }
      // Door_Raise keeps the door open for a tic delay.
      for (const sector of sectors) {
        const wait = zdoom ? waitTics(arg3) : CLASSIC_DOOR_WAIT;
        movePlane(state, sector, 'ceilingHeight', doorTarget(state, project, sector), speed,
          { wait, returnMode: wait > 0 ? 'return' : 'stay', sound: 'DSDOROPN' });
      }
      return 1;
    case 106: { // Door_WaitClose — the wait is the second argument, in tics
      const wait = zdoom ? waitTics(arg3) : CLASSIC_DOOR_WAIT;
      for (const sector of sectors) {
        moveSector(state, { sectorId: sector.id, surface: 'ceilingHeight', height: sector.floorHeight,
          speed: speed * TIC, wait, returnMode: 'return',
          returnHeight: doorTarget(state, project, sector), sound: 'DSDORCLS' });
      }
      return 1;
    }
    case 20: case 36: // Floor_LowerByValue(Times8)
      return planes('byValue', 'floorHeight', -(special === 36 ? arg3 * 8 : arg3), { sound: 'DSPSTART' });
    case 21: case 241: // Floor_LowerToLowest(TxTy)
      return planes('toLowest', 'floorHeight', 0, { sound: 'DSPSTART' });
    case 240: { // Floor_RaiseByTexture
      let moved = 0;
      for (const sector of sectors) {
        const textures = state.walls.filter(wall => wall.left && wall.right &&
          (wall.left.sectorId === sector.id || wall.right.sectorId === sector.id))
          .flatMap(wall => [wall.left.lower, wall.right.lower]);
        // The shortest surrounding lower texture; GZDoom falls back to the display height of the
        // first texture when the sector has none. `Math.min(32000, ...[])` is 32000, which threw
        // the floor through the ceiling of any sector without one.
        // A project with no artwork at all has no `assets` array, and reaching into it aborted
        // the whole frame the first time a map used this special.
        const assets = project.assets || [];
        const heights = assets.filter(asset => textures.includes(asset.id) && asset.height > 0)
          .map(asset => asset.height);
        const height = heights.length ? Math.min(...heights)
          : assets.find(asset => asset.height > 0)?.height ?? 0;
        if (!(height > 0)) continue;
        if (movePlane(state, sector, 'floorHeight', sector.floorHeight + height, planeSpeed, { sound: 'DSPSTART' })) moved++;
      }
      return moved;
    }
    case 258: // Floor_LowerToLowestCeiling — down to the lowest surrounding ceiling
      return floorToCeilings((sector, ceilings) => ceilings.length ? Math.min(...ceilings) : null);
    case 22: // Floor_LowerToNearest
      return planes('toNearestDown', 'floorHeight', 0, { sound: 'DSPSTART' });
    case 23: case 35: // Floor_RaiseByValue(Times8)
      return planes('byValue', 'floorHeight', special === 35 ? arg3 * 8 : arg3, { sound: 'DSPSTART' });
    case 24: // Floor_RaiseToHighest
      return planes('toHighest', 'floorHeight', 0, { sound: 'DSPSTART' });
    case 238: case 99: { // Floor_RaiseToLowestCeiling / Floor_RaiseAndCrushDoom (tag, speed, change, crush)
      // The lowest surrounding ceiling, never through the sector's own; the crusher stops 8 short.
      const gap = special === 99 ? 8 : 0;
      return floorToCeilings((sector, ceilings) =>
        Math.min(ceilings.length ? Math.min(...ceilings) : sector.ceilingHeight, sector.ceilingHeight) - gap,
        { crush: zdoom ? Math.max(0, Math.round(arg4)) : 10 });
    }
    case 25: // Floor_RaiseToNearest
      return planes('toNearestUp', 'floorHeight', 0, { sound: 'DSPSTART' });
    case 257: { // Floor_RaiseToLowest (tag, change, crush) — GZDoom's fixed speed of 2
      let moved = 0;
      for (const sector of sectors) {
        const target = targetFor('toLowest', sector, 'floorHeight', planeHeights(state, project, sector, 'floorHeight'), 0);
        if (movePlane(state, sector, 'floorHeight', target, 2,
          { sound: 'DSPSTART', crush: zdoom ? Math.max(0, Math.round(arg3)) : 10 })) moved++;
      }
      return moved;
    }
    case 259: // Floor_RaiseToCeiling (tag, speed, change, crush, gap)
      return floorToCeilings(sector => sector.ceilingHeight - Math.max(0, arg5));
    case 28: // Floor_RaiseAndCrush (tag, speed, crush, crushmode) — up to 8 below its own ceiling
      return floorToCeilings(sector => sector.ceilingHeight - 8,
        { crush: zdoom ? Math.max(0, Math.round(arg3)) : 10 });
    case 37: case 68: // Floor_MoveToValue(Times8)
      return planes('absolute', 'floorHeight', arg4 ? -arg3 * (special === 68 ? 8 : 1) : arg3 * (special === 68 ? 8 : 1), { sound: 'DSPSTART' });
    case 66: case 67: { // Floor_LowerInstant / RaiseInstant (tag, unused, height × 8)
      for (const sector of sectors) {
        if (!sectorMotionAllowed(sector, 'floorHeight')) continue;
        const target = sector.floorHeight + (special === 66 ? -8 : 8) * arg3;
        if (sector.elevator?.moveCeiling) sector.ceilingHeight += target - sector.floorHeight;
        sector.floorHeight = target;
        state.worldRevision++;
      }
      return 1;
    }
    case 40: case 253: // Ceiling_LowerByValue / ToLowest
      return planes(special === 40 ? 'byValue' : 'toLowest', 'ceilingHeight',
        special === 40 ? -arg3 : 0, { sound: 'DSCNSTRT' });
    case 254: { // Ceiling_LowerToFloor (tag, speed, change, crush, gap)
      let moved = 0;
      for (const sector of sectors)
        if (movePlane(state, sector, 'ceilingHeight', sector.floorHeight + Math.max(0, arg5), planeSpeed,
          { sound: 'DSCNSTRT', crush: zdoom ? Math.max(0, Math.round(arg4)) : 10 })) moved++;
      return moved;
    }
    case 192: { // Ceiling_LowerToHighestFloor (tag, speed, change, crush, gap)
      // The ceiling comes down to the highest floor around the sector plus the gap argument; if
      // that floor is already above the ceiling the move happens instantly instead of lowering.
      let moved = 0;
      for (const sector of sectors) {
        const floors = planeHeights(state, project, sector, 'floorHeight');
        const target = (floors.length ? Math.max(...floors) : sector.floorHeight) + Math.max(0, arg5 || 0);
        if (target >= sector.ceilingHeight) {
          if (target > sector.ceilingHeight) { sector.ceilingHeight = target; state.worldRevision++; moved++; }
          continue;
        }
        if (movePlane(state, sector, 'ceilingHeight', target, planeSpeed,
          { sound: 'DSCNSTRT', crush: zdoom ? Math.max(0, Math.round(arg4)) : 10 })) moved++;
      }
      return moved;
    }
    case 41: case 252: // Ceiling_RaiseByValue / ToNearest
      return planes(special === 41 ? 'byValue' : 'toNearestUp', 'ceilingHeight', special === 41 ? arg3 : 0, { sound: 'DSCNSTRT' });
    case 42: case 196: // Ceiling_CrushAndRaise
      // A crusher repeats until `Ceiling_CrushStop` (44) stops it; one down-up stroke left the
      // ceiling in place for the rest of the level and gave the stop special nothing to stop.
      for (const sector of sectors) {
        // GZDoom passes a gap of 8 to EV_DoCeiling and DCeiling::Tick reverses in both directions
        // without waiting, so the piston hammers instead of resting a second at each end.
        // `arg2` is the damage a tic while the ceiling presses on something; the classic types pass
        // 10. It is also what tells the mover this is a crusher rather than a plane that must back
        // off, which is why a piston used to stop at the first monster's head and hurt nobody.
        moveSector(state, { sectorId: sector.id, surface: 'ceilingHeight', height: sector.floorHeight + 8,
          speed: speed * TIC, returnSpeed: speed * TIC / 2, wait: 0, bottomWait: 0, returnMode: 'cycle',
          returnHeight: sector.ceilingHeight,
          // (tag, speed, crush, crushtype): the third argument is the damage a tic. Reading the
          // speed as the damage made the piston hurt for 8 instead of the 100 the map asked for.
          crush: zdoom ? Math.max(0, Math.round(arg3)) : 10, sound: 'DSCNSTRT' });
      }
      return 1;
    case 43: // Ceiling_LowerAndCrush (tag, speed, crush, crushtype)
      // Without the crush number the ceiling backed away from the first monster instead of
      // pressing on it, so a map's crusher never hurt anybody.
      for (const sector of sectors) movePlane(state, sector, 'ceilingHeight', sector.floorHeight + 8, speed,
        { sound: 'DSCNSTRT', crush: zdoom ? Math.max(0, Math.round(arg3)) : 10 });
      return 1;
    case 44: // Ceiling_CrushStop
      for (const sector of sectors) state.sectorMotions.delete(`${sector.id}:ceilingHeight`);
      return 1;
    case 45: case 195: case 255: // Ceiling_CrushRaiseAndStay(A/SilA) (tag, speed, crush, crushtype)
      // Crushes down to 8 above the floor once, then rises back to where it started and stays.
      // It presses like the other crushers, and rises at half the speed as `DCeiling` does.
      for (const sector of sectors) {
        movePlane(state, sector, 'ceilingHeight', sector.floorHeight + 8, speed,
          { returnMode: 'return', returnSpeedTics: speed / 2, sound: 'DSCNSTRT',
            crush: zdoom ? Math.max(0, Math.round(arg3)) : 10 });
      }
      return 1;
    case 47: case 69: // Ceiling_MoveToValue(Times8) (tag, speed, height, negative)
      return planes('absolute', 'ceilingHeight', arg3 * (special === 69 ? 8 : 1) * (arg4 ? -1 : 1), { sound: 'DSCNSTRT' });
    case 251: { // FloorAndCeiling_LowerRaise (tag, fspeed, cspeed)
      const ceilingSpeed = zdoom ? Math.max(1, arg3) / 8 : CLASSIC_PLANE_SPEED;
      for (const sector of sectors) {
        const floors = planeHeights(state, project, sector, 'floorHeight');
        const ceilings = planeHeights(state, project, sector, 'ceilingHeight');
        movePlane(state, sector, 'ceilingHeight', targetFor('toHighest', sector, 'ceilingHeight', ceilings, 0), ceilingSpeed, {});
        movePlane(state, sector, 'floorHeight', targetFor('toLowest', sector, 'floorHeight', floors, 0), planeSpeed, { sound: 'DSPSTART' });
      }
      return 1;
    }
    case 95: // FloorAndCeiling_LowerByValue
      for (const sector of sectors) {
        movePlane(state, sector, 'floorHeight', sector.floorHeight - arg3, speed, { sound: 'DSPSTART' });
        movePlane(state, sector, 'ceilingHeight', sector.ceilingHeight - arg3, speed, {});
      }
      return 1;
    case 96: // FloorAndCeiling_RaiseByValue
      for (const sector of sectors) {
        movePlane(state, sector, 'floorHeight', sector.floorHeight + arg3, speed, { sound: 'DSPSTART' });
        movePlane(state, sector, 'ceilingHeight', sector.ceilingHeight + arg3, speed, {});
      }
      return 1;
    case 38: case 138: { // Ceiling_Waggle / Floor_Waggle (tag, amplitude, frequency, delay, time)
      // The map makes a surface drift forever; a title map waggles the control sectors of its
      // 3D floors, so the platform the bed stands on floats.
      return startWaggle(state, { tag: arg1, amplitude: arg2, speed: arg3, offset: arg4,
        timer: arg5, ceiling: special === 38 }) ? 1 : 0;
    }
    case 60: case 62: case 64: case 206: { // platforms: down/up cycles
      // GZDoom's lowered platforms stop a lip above the lowest floor around them (8 units,
      // or Plat_DownWaitUpStayLip's own), and a perpetual platform runs until Plat_Stop.
      const down = special !== 64;
      const lip = !zdoom ? 0 : special === 206 ? arg4 : 8;
      for (const sector of sectors) {
        const others = planeHeights(state, project, sector, 'floorHeight');
        const low = Math.min(sector.floorHeight, targetFor('toLowest', sector, 'floorHeight', others, 0) + lip);
        const high = targetFor('toHighest', sector, 'floorHeight', others, 0);
        moveSector(state, { sectorId: sector.id, surface: 'floorHeight', height: down ? low : high,
          speed: speed * TIC, wait: Math.max(0, (arg3 || 0) / TIC),
          returnMode: special === 60 ? 'cycle' : 'return',
          returnHeight: special === 60 ? high : sector.floorHeight, sound: 'DSPSTART' });
      }
      return 1;
    }
    case 63: case 65: // Plat_DownByValue / Plat_UpByValue (tag, speed, delay, height × 8)
      return planes('byValue', 'floorHeight', (special === 63 ? -8 : 8) * arg4,
        { wait: zdoom ? waitTics(arg3) : CLASSIC_DOOR_WAIT, returnMode: 'return', sound: 'DSPSTART' });
    case 228: // Plat_RaiseAndStayTx0 — up to the next higher floor
      return planes('toNearestUp', 'floorHeight', 0, { sound: 'DSPSTART' });
    case 230: // Plat_UpByValueStayTx (tag, speed, height × 8)
      return planes('byValue', 'floorHeight', arg3 * 8, { sound: 'DSPSTART' });
    case 61: // Plat_Stop
      for (const sector of sectors) state.sectorMotions.delete(`${sector.id}:floorHeight`);
      return 1;
    case 245: case 246: case 247: { // Elevators move both planes by the same amount.
      for (const sector of sectors) {
        const height = special === 246 ? liveSector(state, line?.right?.sectorId)?.floorHeight
          : sectorPlaneTarget(project, state.sectors, sector, 'floorHeight', special === 245 ? 'toNearestUp' : 'toNearestDown');
        if (!Number.isFinite(height)) continue;
        const speed = planeSpeed * TIC;
        moveSector(state, { sectorId: sector.id, surface: 'floorHeight', height,
          speed, wait: 0, returnMode: 'stay', sound: 'DSPSTART', moveCeiling: true });
      }
      return 1;
    }
    case 231: { // Plat_ToggleCeiling
      for (const sector of sectors) {
        const open = Math.abs(sector.ceilingHeight - doorTarget(state, project, sector)) < 1;
        movePlane(state, sector, 'ceilingHeight', open ? sector.floorHeight : doorTarget(state, project, sector), speed,
          { sound: open ? 'DSDORCLS' : 'DSDOROPN' });
      }
      return 1;
    }
    case 70: case 71: { // Teleport (tid, tag, nosourcefog) / Teleport_NoFog (tid, useangle, tag, keepheight)
      const position = teleportDestination(state, arg1, special === 70 ? arg2 : arg3);
      if (!position) return 0;
      const victim = activatorThing(state, options.activator);
      // Teleport_NoFog's useangle 0 keeps the thing's own facing and momentum (GZDoom's
      // TELF_KEEPORIENTATION), and keepheight keeps its height above the floor.
      const keepOrientation = special === 71 && !arg2;
      if (victim && special === 71 && arg4) {
        const from = victim.type === 'player' ? state.player : victim;
        const above = (Number.isFinite(from.z) ? from.z : sectorFloorAt(state, from)) - sectorFloorAt(state, from);
        position.z = sectorFloorAt(state, position) + above;
      }
      if (victim) {
        placeThing(state, victim, position, { keepMomentum: keepOrientation });
        if (position.angle !== undefined && !keepOrientation) {
          if (victim.type === 'player') state.player.angle = position.angle * Math.PI / 180;
          else victim.angle = position.angle;
        }
      }
      if (special === 70) teleportSound(state, position);
      return 1;
    }
    case 74: // Teleport_NewMap
      options.changeLevel?.(arg1);
      return 1;
    case 75: case 243: // Teleport_EndGame / Exit_Normal
      options.finishLevel?.('normal');
      return 1;
    case 244: // Exit_Secret
      options.finishLevel?.('secret');
      return 1;
    case 73: { // DamageThing (amount, mod) — hurts the activator; 0 kills, a negative amount heals
      const victim = activatorThing(state, options.activator);
      if (!victim) return 0;
      if (arg1 < 0) healThing(project, state, victim, -arg1, 0);
      else damageActor(project, state, victim, arg1 || TELEFRAG_DAMAGE, options);
      return 1;
    }
    case 119: { // Thing_Damage (tid, amount, mod) — tid 0 is the activator; a negative amount heals
      const victims = arg1 ? actorsByTid(state, arg1) : [activatorThing(state, options.activator)].filter(Boolean);
      for (const entity of victims) {
        if (arg2 > 0) damageActor(project, state, entity, arg2, options);
        else if (arg2 < 0) healThing(project, state, entity, -arg2, 0);
      }
      return 1;
    }
    case 248: { // HealThing (amount, max) — max 0 is the normal maximum, 1 the soulsphere limit
      const victim = activatorThing(state, options.activator);
      if (!victim) return 0;
      const limit = victim.type !== 'player' || !arg2 ? 0 : arg2 === 1 ? 200 : arg2;
      healThing(project, state, victim, arg1, limit);
      return 1;
    }
    case 130: case 131: { // Thing_Activate / Thing_Deactivate
      // Dormant monsters stand still until something activates them, which is
      // how Hexen maps stage reinforcements.
      let changed = 0;
      for (const entity of actorsByTid(state, arg1)) {
        entity.dormant = special === 131;
        entity.ambush = entity.ambush ?? false;
        changed++;
      }
      return changed;
    }
    case 132: { // Thing_Remove (tid) — tid 0 removes the activator; players are never removed
      const self = arg1 ? null : activatorThing(state, options.activator);
      const victims = arg1 ? actorsByTid(state, arg1) : self && self.type !== 'player' ? [self] : [];
      let removed = 0;
      for (const entity of victims) {
        if (entity.type === 'player') continue;
        options.onRemove?.(entity);
        removed++;
      }
      return arg1 ? removed : 1;
    }
    case 133: { // Thing_Destroy (tid, extreme, tag) — kills; tid 0 and tag 0 is a massacre
      const alive = entity => entity.type !== 'player' && entity.health > 0;
      const inTag = entity => !arg3 || sectorAt(state.sectors, entity.x, entity.y)?.tag === arg3;
      const victims = arg1 ? actorsByTid(state, arg1).filter(entity => alive(entity) && inTag(entity))
        : arg3 ? state.entities.filter(entity => alive(entity) && inTag(entity))
          : state.entities.filter(entity => entity.type === 'enemy' && entity.health > 0);
      for (const entity of victims) damageActor(project, state, entity, arg2 ? TELEFRAG_DAMAGE : entity.health, options);
      return 1;
    }
    case 134: case 136: { // Thing_Projectile(+Gravity) (tid, type, angle, speed, vspeed)
      // Every thing with the tid fires; tid 0 fires from the activator.
      const origins = arg1 ? actorsByTid(state, arg1) : [activatorThing(state, options.activator)].filter(Boolean);
      for (const entity of origins) {
        options.projectile?.({ entity, type: arg2, angle: arg3, speed: arg4, vspeed: arg5 });
      }
      return origins.length ? 1 : 0;
    }
    case 237: { // ChangeCamera
      // `tid` is the camera actor; 0 hands the view back to the player. A title map films
      // the scene from a SecurityCamera while the player start sits out of sight.
      if (!arg1) { state.viewCamera = null; state.viewCameraHeight = 0; return 1; }
      const camera = actorByTid(state, arg1);
      if (!camera) { if (arg2) state.viewCamera = null; return 0; }
      // GZDoom films from an actor at `Z() + GetCameraHeight()`, and `GetCameraHeight` is the
      // class's `CameraHeight` or, when it has none, half its height (`r_utility.cpp` uses it
      // for every non-player camera). A `SecurityCamera` is 16 tall, so its eye sits 8 above
      // the spot the map placed it rather than on it.
      const eye = camera.cameraHeight ?? Math.round((actorOf(project, camera)?.height ?? 0) / 2);
      state.viewCamera = camera.id;
      state.viewCameraHeight = eye;
      return 1;
    }
    case 125: { // Thing_Move (tid, mapspot, nofog) — tid 0 is the activator
      const entity = arg1 ? actorsByTid(state, arg1)[0] : activatorThing(state, options.activator);
      const spot = actorsByTid(state, arg2)[0];
      if (!entity || !spot) return 0;
      placeThing(state, entity, { x: spot.x, y: spot.y, z: floorAt(state, spot) });
      return 1;
    }
    case 135: case 137: case 139: { // Thing_Spawn / NoFog / SpawnFacing
      let spawned = 0;
      const spots = actorsByTid(state, arg1);
      for (const spot of spots) {
        const angle = special === 139 ? spot.angle : arg3 * 360 / 256;
        if (options.spawn?.({ x: spot.x, y: spot.y, z: sectorFloorAt(state, spot), type: arg2, angle, tid: arg4 })) spawned++;
      }
      return spawned;
    }
    case 110: case 111: case 112: case 113: case 114: case 115: case 116: case 117: { // lights
      const amount = arg2;
      for (const sector of sectors) {
        const before = sector.light;
        // A new lighting special replaces a fade still in progress, as GZDoom's thinker does.
        if (special !== 114 && special !== 115 && special !== 116) state.sectorMotions.delete(`${sector.id}:light`);
        if (special === 113 && arg3 > 0) { // Light_Fade (tag, value, tics)
          const target = Math.max(0, Math.min(255, amount));
          state.sectorMotions.set(`${sector.id}:light`, { sectorId: sector.id, surface: 'light', height: target,
            speed: Math.abs(target - sector.light) / (arg3 / TIC), wait: 0, returnMode: 'stay',
            origin: sector.light, direction: 'out', waiting: 0 });
          continue;
        }
        if (special === 110) sector.light = Math.min(255, sector.light + amount);
        else if (special === 111) sector.light = Math.max(0, sector.light - amount);
        else if (special === 112 || special === 113) sector.light = Math.max(0, Math.min(255, amount));
        else if (special === 114 || special === 115 || special === 116) continue;
        if (sector.light !== before) state.worldRevision++;
      }
      // Glow, flicker and strobe are not animated here yet, so the special did *not* happen: saying
      // it did hid the fact from `unsupportedSpecials`, and the import report told the author
      // their lighting worked.
      return special === 114 || special === 115 || special === 116 ? 0 : 1;
    }
    case 109: { // Light_ForceLightning (mode) — a flash that brightens every sky sector and
      // then fades it back, as Hexen's DLightningThinker does. Mode 2 only stops the storm,
      // which this engine does not run, so it must not flash.
      if (arg1 === 2) return 1;
      // GZDoom rolls 200..231 for the flash; the top of that range is used so the flash also
      // brightens a default-lit (208) sector instead of being swallowed by it.
      const flashLight = 231;
      let changed = false;
      for (const sector of state.sectors) {
        if (!sector.sky || sector.light >= flashLight) continue;
        const original = sector.light;
        sector.light = flashLight;
        // A fresh flash replaces the previous one, the way the other light specials replace a fade.
        state.sectorMotions.delete(`${sector.id}:light`);
        state.sectorMotions.set(`${sector.id}:light`, { sectorId: sector.id, surface: 'light',
          height: original, origin: flashLight, speed: 4 * TIC, wait: 0, returnMode: 'stay',
          direction: 'out', waiting: 0 });
        changed = true;
      }
      if (changed) state.worldRevision++;
      state.lightning = Math.max(state.lightning || 0, 1);
      return 1;
    }
    case 232: case 233: case 234: { // Light_StrobeDoom / Min/MaxNeighbor
      // 232 strobes, which this runtime does not animate yet; the min/max neighbours below do.
      if (special === 232) return 0;
      for (const sector of sectors) {
        const neighbours = neighbourIds(project, sector.id).map(id => liveSector(state, id)).filter(Boolean);
        if (!neighbours.length) continue;
        const lights = neighbours.map(neighbour => neighbour.light);
        // Light_MinNeighbor only ever darkens: the sector's own level is part of the minimum.
        if (special === 233) sector.light = Math.min(sector.light, ...lights);
        if (special === 234) sector.light = Math.max(...lights);
      }
      state.worldRevision++;
      return 1;
    }
    case 53: { // Line_SetTextureOffset (id, x, y, side, flags)
      // x and y are 16.16 fixed point and 32767.0 leaves an axis alone. Flags 1/2/4 pick the
      // upper/middle/lower part (a side here has one offset for all of them); 8 adds instead.
      const NO_CHANGE = 32767 * 65536;
      if (!arg1 || arg4 < 0 || arg4 > 1 || !(arg5 & 7)) return 0;
      const add = (arg5 & 8) !== 0;
      // The importer stores a UDMF line `id` in `tag`, which is what `GetLineIdIterator` walks, so
      // the first argument is matched there.
      for (const wall of state.walls) if (wall.tag === arg1) {
        const side = arg4 ? wall.left : wall.right;
        if (!side) continue;
        if (arg2 !== NO_CHANGE) side.offsetX = (add ? Number(side.offsetX) || 0 : 0) + arg2 / 65536;
        if (arg3 !== NO_CHANGE) side.offsetY = (add ? Number(side.offsetY) || 0 : 0) + arg3 / 65536;
      }
      state.worldRevision++;
      return 1;
    }
    case 55: { // Line_SetBlocking (id, setflags, clearflags)
      // Flag masks, not a mode: 1 BLOCKING, 2 BLOCKMONSTERS, 4 BLOCK_PLAYERS, 32 BLOCKEVERYTHING and
      // 64 RAILING stop players; monster-only blocking lives in the line's flags.
      if (!arg1) return 0;
      const BLOCKS_PLAYERS = 1 | 4 | 32 | 64;
      for (const wall of state.walls) {
        if (wall.tag !== arg1 && wall.id !== arg1) continue;
        const front = state.sectors.find(sector => sector.id === wall.right?.sectorId);
        const back = state.sectors.find(sector => sector.id === wall.left?.sectorId);
        const blocking = (wall.solid && !(arg3 & BLOCKS_PLAYERS)) || Boolean(arg2 & BLOCKS_PLAYERS);
        wall.solid = blocking || !front || !back;
        wall.flags = ((Number(wall.flags) || 0) & ~(arg3 & 3)) | (arg2 & 3);
      }
      state.worldRevision++;
      return 1;
    }
    case 80: case 226: // ACS_Execute / ACS_ExecuteAlways
      return scripts?.execute(arg1, [arg3, arg4, arg5], { always: special === 226, activator: options.activator }) ? 1 : 0;
    case 84: // ACS_ExecuteWithResult (script, a1, a2, a3, a4)
      return scripts?.execute(arg1, [arg2, arg3, arg4, arg5], { always: true, wantResult: true, activator: options.activator }) ?? 0;
    case 83: case 85: // ACS_LockedExecute(Door) (script, map, a1, a2, lock)
      if (!hasLockKey(project, state, arg5)) {
        options.message?.('You need a key to open this door.');
        return 0;
      }
      return scripts?.execute(arg1, [arg3, arg4, 0], { always: false, activator: options.activator }) ? 1 : 0;
    case 81: // ACS_Suspend (script, map)
      scripts?.suspend(arg1);
      return 1;
    case 82: // ACS_Terminate (script, map)
      scripts?.terminate(arg1);
      return 1;
    case 26: case 27: case 31: case 32: { // Stairs_BuildDown / BuildUp(+Sync) (tag, speed, height, delay)
      const rising = special === 27 || special === 32;
      // A step of zero builds nothing, and GZDoom refuses a stair whose speed is zero.
      const step = Math.max(0, arg3);
      if (!step || !(speed > 0)) return 0;
      const delay = Math.max(0, arg4 || 0) / TIC;
      const ordered = [...sectors].sort((a, b) => stairDistance(project, line, a) - stairDistance(project, line, b));
      // Doom's staircase ripples: each step waits for the one before it to reach its height (and
      // for the authored delay) before it starts. Raising every step at once is what a single
      // `Floor_RaiseByValue` looks like, not a staircase.
      const stroke = Math.abs(step) / (speed * TIC) + delay;
      ordered.forEach((sector, index) => {
        const target = sector.floorHeight + (rising ? 1 : -1) * step * (index + 1);
        movePlane(state, sector, 'floorHeight', target, speed, { sound: 'DSPSTART', startDelay: index ? index * stroke : 0 });
      });
      return ordered.length;
    }
    case 202: { // Generic_Door — tag, speed, kind, delay (octics), lock
      // Kind and delay are the third and fourth arguments, after tag and speed. Reading
      // them one argument too early made the speed double as the kind bitfield (a speed
      // of 82 is kind 2, "close first") and dropped the authored delay, so a door opened
      // and shut again in the same moment and could never be walked through.
      const kind = arg3 & 63;
      if (kind > 3) return 0; // GZDoom performs 0 raise, 1 open, 2 close-wait-open, 3 close
      if (arg5 && !hasLockKey(project, state, arg5)) {
        options.message?.('You need a key to open this door.');
        return 0;
      }
      const wait = zdoom ? waitOctics(arg4) : CLASSIC_DOOR_WAIT;
      const closingFirst = kind === 2 || kind === 3, cycle = kind === 0 || kind === 2;
      for (const sector of sectors) {
        const open = doorTarget(state, project, sector), closed = sector.floorHeight;
        const first = closingFirst ? closed : open;
        moveSector(state, { sectorId: sector.id, surface: 'ceilingHeight', height: first,
          speed: speed * TIC, wait: cycle ? wait : 0,
          returnMode: cycle ? 'return' : 'stay', returnHeight: closingFirst ? open : closed,
          sound: closingFirst ? 'DSDORCLS' : 'DSDOROPN' });
      }
      return 1;
    }
    case 203: { // Generic_Lift — tag, speed, delay (octics), target, height
      const kind = arg4, height = Math.max(0, arg5 || 0) * 8;
      const wait = zdoom ? waitOctics(arg3) : CLASSIC_DOOR_WAIT;
      for (const sector of sectors) {
        const others = planeHeights(state, project, sector, 'floorHeight');
        const lowest = targetFor('toLowest', sector, 'floorHeight', others, 0);
        const highest = others.length ? Math.max(...others) : sector.floorHeight;
        const ceilings = planeHeights(state, project, sector, 'ceilingHeight');
        // GZDoom's target table: 1 downWaitUpStay, 2 downToNearestFloor, 3 downToLowestCeiling,
        // 4 platPerpetualRaise, anything else platUpByValue. A perpetual raise ignores the height
        // argument and travels between the lowest floor around it and its own floor.
        const target = kind === 2 ? targetFor('toNearestDown', sector, 'floorHeight', others, 0)
          : kind === 3 ? Math.max(sector.floorHeight, ceilings.length ? Math.min(...ceilings) : sector.floorHeight)
            : kind === 4 ? Math.max(sector.floorHeight, highest)
              : kind === 1 ? lowest
                : sector.floorHeight + height;
        moveSector(state, { sectorId: sector.id, surface: 'floorHeight', height: target,
          speed: speed * TIC, wait,
          returnMode: kind === 1 || kind === 2 || kind === 4 ? (kind === 4 ? 'cycle' : 'return') : 'stay',
          returnHeight: kind === 4 ? lowest : sector.floorHeight, sound: 'DSPSTART' });
      }
      return 1;
    }
    case 214: { // Sector_SetDamage
      for (const sector of sectors) sector.damage = arg2;
      state.worldRevision++;
      return 1;
    }
    case 249: { // Door_CloseWaitOpen (tag, speed, delay in octics)
      for (const sector of sectors) {
        moveSector(state, { sectorId: sector.id, surface: 'ceilingHeight', height: sector.floorHeight,
          speed: speed * TIC, wait: zdoom ? waitOctics(arg3) : CLASSIC_DOOR_WAIT, returnMode: 'return',
          returnHeight: doorTarget(state, project, sector), sound: 'DSDORCLS' });
      }
      return 1;
    }
    default:
      return NOP_SPECIALS.has(special) ? 0 : undefined;
  }
}

const LOCK_KEYS = { 1: 'blueCard', 2: 'yellowCard', 3: 'redCard', 4: 'blueSkull', 5: 'yellowSkull', 6: 'redSkull',
  100: 'anyBlue', 101: 'anyYellow', 102: 'anyRed', 129: 'anyBlue', 130: 'anyYellow', 131: 'anyRed' };

/** Hexen key numbers map onto the inventory keys the runtime already tracks. */
function hasLockKey(project, state, lock) {
  if (!lock) return true;
  const key = LOCK_KEYS[lock];
  if (!key) return true;
  const keys = state.inventory?.keys;
  if (!keys) return false;
  if (key === 'anyBlue') return keys.has('blueCard') || keys.has('blueSkull');
  if (key === 'anyYellow') return keys.has('yellowCard') || keys.has('yellowSkull');
  if (key === 'anyRed') return keys.has('redCard') || keys.has('redSkull');
  return keys.has(key);
}

/**
 * Which of a map's specials this runtime cannot perform, named for the user.
 * Both linedef triggers and `LSPEC` calls inside scripts are reported.
 */
export function unsupportedSpecials(specials, { format = 'zdoom' } = {}) {
  const performed = format === 'classic' ? classicSpecialSupported : special => SUPPORTED_SPECIALS.has(special);
  const missing = new Set();
  for (const special of specials) {
    if (!special || performed(special)) continue;
    missing.add(specialLabel(special, format));
  }
  return [...missing];
}
