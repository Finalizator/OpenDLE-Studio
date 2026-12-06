import { sectorAt, entitySector, containsPoint } from './sectors.js';
import { traceGrid, forEachCellAlong } from './trace-grid.js';
import { volumeDistance } from './brush-trace.js';
import { recordDamage } from './player-state.js';
import { wallOpeningContains, wallOpeningCoversBody, wallOpeningIntervals } from './wall-openings.js';
import { doomRandomByte } from './gzdoom-random.js';

/**
 * The id to sector map used by the traces below.
 *
 * `geometryDistance` runs once per enemy movement candidate, so on a level with a
 * hundred monsters it is called hundreds of times per frame. Rebuilding this map per
 * call allocated thousands of entries and objects per frame, which is what the major
 * GC pauses in the browser were collecting; the sectors themselves only change height
 * in place, so the array identity (plus its length) is a safe key.
 */
const sectorMaps = new WeakMap();
function sectorMapOf(state) {
  const cached = sectorMaps.get(state.sectors);
  if (cached && cached.length === state.sectors.length) return cached.map;
  const map = new Map(state.sectors.map(sector => [sector.id, sector]));
  sectorMaps.set(state.sectors, { length: state.sectors.length, map });
  return map;
}

export function damagePlayer(state, amount, direction = 'front', thrustDirection = null, extraThrust = 0) {
  if (state.playerStats.invulnerable > 0 || state.playerStats.health <= 0) return;
  if (state.settings?.difficulty === 1) amount = Math.floor(amount / 2);
  const thrust = Math.min(32, amount * 0.125) + extraThrust;
  if (thrustDirection && thrust >= .01) thrustPlayer(state, thrust, thrustDirection);
  const stats = state.playerStats, absorbed = Math.min(stats.armor, Math.floor(amount / stats.armorDivisor));
  stats.armor -= absorbed; stats.health = Math.max(0, stats.health - (amount - absorbed));
  if (stats.health > 0 && amount - absorbed > 0) doomRandomByte(state, 'ActorTakeDamage');
  recordDamage(state, amount - absorbed, direction);
}
export function thrustPlayer(state, thrust, direction) {
  const length = Math.hypot(direction.x, direction.y);
  if (!length || !(thrust > 0)) return;
  const velocity = state.motionModel === 'source' ? state.motion : state.momentum;
  if (!velocity) return;
  const scale = state.motionModel === 'source' ? 35 : 1;
  velocity.x += direction.x / length * thrust * scale;
  velocity.y += direction.y / length * thrust * scale;
}
export function randomDamage(state, damage, sides) {
  state.randomSeed = (Math.imul(state.randomSeed, 1664525) + 1013904223) >>> 0;
  return damage * (1 + Math.floor(state.randomSeed / 4294967296 * sides));
}
export function soundEvent(state, name, volume = 1, position) {
  if (state.sounds.length >= 64) { state.soundOverflow = (state.soundOverflow || 0) + 1; return; }
  state.sounds.push({ name, volume, ...(position ? { x: position.x, y: position.y } : {}) });
}
/**
 * A place to play a sound at: the middle of a sector.
 *
 * A door, a lift, a crusher and a switch all make their noise *somewhere*, and GZDoom plays it
 * from there (`S_Sound(sector, …)`), distance-attenuated and panned. An event with no position
 * is played at full volume from everywhere, which is what every one of them used to do: a door
 * closing across the map was as loud as one at the player's shoulder.
 */
export function sectorSoundPosition(state, sectorId) {
  const sector = state.sectors?.find(item => item.id === sectorId);
  const bounds = sector?.bounds;
  if (!bounds) return undefined;
  return { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: sector.floorHeight };
}
/** The place a wall's own noise comes from: the middle of the sector on its right side. */
export function wallSoundPosition(state, wall) {
  return sectorSoundPosition(state, wall?.right?.sectorId) || wall?.start;
}
/** The height a thing occupies: its own `z` when set, otherwise its sector floor. */
export function floorAt(state, position) {
  if (position.z !== undefined && position.z !== null) return position.z;
  const sectorFloor = (sectorAt(state.sectors, position.x, position.y)?.floorHeight ?? 0) + (position.elevation || 0);
  // A terrain is a model, not a sector: without this the ground under a hill is the sector floor
  // and a monster stands inside the slope it is standing on.
  const surface = state?.terrainSurface?.heightAt(position.x, position.y);
  return surface !== null && surface !== undefined ? Math.max(sectorFloor, surface) : sectorFloor;
}

export function entityHeight(entity) {
  return entity.type === 'player' ? 56 : entity.height ?? (entity.physics?.body !== 'none' ? entity.physics?.height : undefined) ?? 56;
}

/**
 * Sector floor directly under a position, ignoring the height the thing occupies.
 *
 * Spawning uses this: a map spot or spawner keeps its own `z` from whenever it was
 * moved, and copying that height put the new actor inside the floor.
 */
export function sectorFloorAt(state, position) {
  const sector = sectorAt(state.sectors, position.x, position.y);
  return sector ? sector.floorHeight : (position.z ?? 0);
}
/**
 * Whether the player can reach an item: inside the box around it, inside the
 * vertical window, and (unless `overSteps`) not separated from it by a wall. A
 * shelf or a ledge is a solid wall around a raised floor, so reaching up onto one
 * skips the trace — otherwise a chainsaw sitting on a ledge could never be taken.
 */
export function playerReachesEntity(state, entity, distance, height, below, { overSteps = false, stepHeight = 24 } = {}) {
  const dx = entity.x - state.player.x, dy = entity.y - state.player.y;
  const playerFloor = floorAt(state, state.player), itemFloor = floorAt(state, entity);
  const rise = itemFloor - playerFloor;
  if (Math.abs(dx) >= distance || Math.abs(dy) >= distance || rise > height || rise < -below) return false;
  if (overSteps && rise > stepHeight) return true;
  const range = Math.hypot(dx, dy);
  const origin = { x: state.player.x, y: state.player.y, z: Math.max(playerFloor, itemFloor) + 1 };
  return geometryDistance(state, origin, { x: dx / (range || 1), y: dy / (range || 1), z: 0 }, range + .01, true) >= range;
}
export function entityDistance(state, origin, direction, entity, range, radius = entity.radius ?? 20) {
  const bottom = floorAt(state, entity), top = bottom + entityHeight(entity);
  const ox = origin.x - entity.x, oy = origin.y - entity.y;
  const a = direction.x ** 2 + direction.y ** 2, b = 2 * (ox * direction.x + oy * direction.y), c = ox ** 2 + oy ** 2 - radius ** 2;
  const discriminant = b * b - 4 * a * c;
  const candidates = c <= 0 && origin.z >= bottom && origin.z <= top ? [0] : [];
  if (a > 1e-9 && discriminant >= 0) candidates.push((-b - Math.sqrt(discriminant)) / (2 * a), (-b + Math.sqrt(discriminant)) / (2 * a));
  if (Math.abs(direction.z) > 1e-9) candidates.push((bottom - origin.z) / direction.z, (top - origin.z) / direction.z);
  let nearest = range;
  for (const distance of candidates) {
    const z = origin.z + direction.z * distance, x = ox + direction.x * distance, y = oy + direction.y * distance;
    if (distance >= 0 && distance < nearest && z >= bottom - 1e-7 && z <= top + 1e-7 && x * x + y * y <= radius ** 2 + 1e-7) nearest = distance;
  }
  return nearest < range ? nearest : null;
}

function monsterTargetDistance(state, origin, direction, candidate, range, horizontalOnly = false,
  radius = candidate === state.player ? 16 : candidate.radius ?? 20, projectileHeight = 0) {
  const bottom = floorAt(state, candidate);
  const axes = [
    [origin.x, direction.x, candidate.x - radius, candidate.x + radius],
    [origin.y, direction.y, candidate.y - radius, candidate.y + radius],
  ];
  if (!horizontalOnly) axes.push([origin.z, direction.z, bottom - projectileHeight, bottom + entityHeight(candidate)]);
  let near = 0, far = range;
  for (const [start, velocity, min, max] of axes) {
    if (Math.abs(velocity) < 1e-12) {
      if (start < min || start > max) return null;
      continue;
    }
    const a = (min - start) / velocity, b = (max - start) / velocity;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (far < near) return null;
  }
  return far > 0 && near < range ? Math.max(1e-5, near) : null;
}

/** The first living combatant on a monster's shot, before solid geometry. */
export function monsterShotTarget(state, shooter, origin, direction, range, canHit = () => true) {
  let nearest = geometryDistance(state, origin, direction, range), target = null;
  const candidates = [...state.entities.filter(entity => entity !== shooter && entity.type === 'enemy' && entity.health > 0 && canHit(entity)),
    ...(state.playerStats.health > 0 ? [state.player] : [])];
  for (const candidate of candidates) {
    const hit = monsterTargetDistance(state, origin, direction, candidate, nearest);
    if (hit !== null) { nearest = hit; target = candidate; }
  }
  return target;
}

/** Find the first shootable actor within the vertical aiming window of an unscattered shot. */
export function monsterAimPitch(state, shooter, origin, angle, range, canHit = () => true) {
  const dx = Math.cos(angle), dy = Math.sin(angle), limit = 35 * Math.PI / 180;
  const candidates = [...state.entities.filter(entity => entity !== shooter && entity.type === 'enemy' && entity.health > 0 && canHit(entity)),
    ...(state.playerStats.health > 0 ? [state.player] : [])];
  const hits = [];
  for (const candidate of candidates) {
    const distance = monsterTargetDistance(state, origin, { x: dx, y: dy }, candidate, range, true);
    if (distance === null) continue;
    hits.push({ candidate, distance });
  }
  if (!hits.length) return 0;
  hits.sort((a, b) => a.distance - b.distance);
  const walls = [], seen = new Set(), sectors = sectorMapOf(state);
  const addWall = wall => {
    if (seen.has(wall)) return;
    seen.add(wall);
    const sx = wall.end.x - wall.start.x, sy = wall.end.y - wall.start.y;
    const cross = dx * sy - dy * sx;
    if (Math.abs(cross) < 1e-9) return;
    const qx = wall.start.x - origin.x, qy = wall.start.y - origin.y;
    const distance = (qx * sy - qy * sx) / cross, t = (qx * dy - qy * dx) / cross;
    if (distance > 1e-5 && distance < range && t >= 0 && t <= 1) walls.push({ wall, distance, t });
  };
  const grid = traceGrid(state);
  if (origin.x >= grid.minX && origin.x <= grid.maxX && origin.y >= grid.minY && origin.y <= grid.maxY) {
    forEachCellAlong(grid, origin.x, origin.y, dx, dy, range, cellWalls => {
      for (const wall of cellWalls) addWall(wall);
      return false;
    });
  } else {
    for (const wall of state.walls) addWall(wall);
  }
  walls.sort((a, b) => a.distance - b.distance);
  let windows = [[-limit, limit]], wallIndex = 0;
  for (const { candidate, distance } of hits) {
    while (wallIndex < walls.length && walls[wallIndex].distance < distance) {
      const { wall, distance: wallDistance, t } = walls[wallIndex++];
      const front = sectors.get(wall.right?.sectorId), back = sectors.get(wall.left?.sectorId);
      if (!front && !back && !wall.solid) continue;
      const openings = wallOpeningIntervals(wall.openings, t);
      if (front && back) openings.push([Math.max(front.floorHeight, back.floorHeight), Math.min(front.ceilingHeight, back.ceilingHeight)]);
      const allowed = openings.filter(([low, high]) => high > low)
        .map(([low, high]) => [Math.atan2(low - origin.z, wallDistance), Math.atan2(high - origin.z, wallDistance)]);
      windows = windows.flatMap(([low, high]) => allowed.map(([a, b]) => [Math.max(low, a), Math.min(high, b)])
        .filter(([a, b]) => b > a));
      if (!windows.length) return 0;
    }
    const bottom = floorAt(state, candidate), top = bottom + entityHeight(candidate);
    const low = Math.atan2(bottom - origin.z, distance), high = Math.atan2(top - origin.z, distance);
    for (const [a, b] of windows) {
      const start = Math.max(a, low), end = Math.min(b, high);
      if (end <= start) continue;
      const pitch = (start + end) / 2, horizontal = Math.cos(pitch);
      const direction = { x: dx * horizontal, y: dy * horizontal, z: Math.sin(pitch) };
      const targetDistance = monsterTargetDistance(state, origin, direction, candidate, range);
      if (targetDistance !== null && geometryDistance(state, origin, direction, targetDistance + .01) >= targetDistance) return pitch;
    }
  }
  return 0;
}
// Traces geometry in 3D so open portals do not behave like solid walls.
export function geometryDistance(state, origin, direction, range, movement = false, { ignoreWalls = false } = {}) {
  let nearest = range;
  const sectors = sectorMapOf(state);
  const vertical = direction.z || 0;
  const testWall = wall => {
    const sx = wall.end.x - wall.start.x, sy = wall.end.y - wall.start.y;
    const cross = direction.x * sy - direction.y * sx;
    if (Math.abs(cross) < 1e-9) return;
    const qx = wall.start.x - origin.x, qy = wall.start.y - origin.y;
    const distance = (qx * sy - qy * sx) / cross, u = (qx * direction.y - qy * direction.x) / cross;
    if (distance <= 1e-5 || distance >= nearest || u < 0 || u > 1) return;
    const front = sectors.get(wall.right?.sectorId), back = sectors.get(wall.left?.sectorId);
    const height = origin.z + vertical * distance;
    // An aperture is a hole in the surface, so a trace through it passes even when the line is
    // marked solid: blocking is geometry, and the shape the mapper cut is not there.
    if (wall.openings?.length && wallOpeningContains(wall.openings, u, height)) return;
    if (!(movement && wall.solid) && front && back && height > Math.max(front.floorHeight, back.floorHeight) && height < Math.min(front.ceilingHeight, back.ceilingHeight)) return;
    if (!front && !back && !wall.solid) return;
    nearest = distance;
  };
  // Brush faces block sight, bullets, missiles and steps alike: a brush is solid or the mapper
  // marked it passable, and a passable one never reaches this list.
  const testBrush = brush => {
    const distance = volumeDistance(brush, origin, direction, nearest);
    if (distance < nearest) nearest = distance;
  };
  // A terrain is a model, so no sector plane describes it: without this a rocket flies into a
  // hillside and explodes on the sector floor under it, a bullet aimed at a slope passes through
  // to whatever is behind, and a monster sees a player standing behind a hill.
  const testTerrain = () => {
    const surface = state.terrainSurface;
    if (!surface || origin.z > surface.maxHeight) return;
    // Sampled, and coarsely on purpose: a hill is tens of units across and the caller needs a
    // distance, not the exact triangle. Eight units is finer than any step a body can take.
    const stride = 8;
    for (let distance = stride; distance < nearest; distance += stride) {
      const height = surface.heightAt(origin.x + direction.x * distance, origin.y + direction.y * distance);
      if (height === null) continue;
      if (origin.z + vertical * distance <= height) { nearest = distance; return; }
    }
  };
  // Each of a sector's height planes, without building an array for them: the sector's own floor
  // and ceiling, then the top and bottom of every *solid* 3D floor over it. GZDoom's `AimTraverse`
  // and `ShootTraverse` walk `ffloors` the same way, and a platform this engine already collides
  // with was invisible to a bullet and to a line of sight.
  const testPlane = (height, sector) => {
    const distance = (height - origin.z) / vertical;
    if (distance > 1e-5 && distance < nearest &&
      containsPoint(sector.rings, origin.x + direction.x * distance, origin.y + direction.y * distance)) nearest = distance;
  };
  const testSector = sector => {
    testPlane(sector.floorHeight, sector);
    // A sky ceiling stops a shot as much as any other: GZDoom's trace tests the ceiling plane
    // without asking what is drawn on it, so a bullet fired up in an outdoor area hit the sky
    // ceiling and one here passed through it into whatever lay beyond.
    testPlane(sector.ceilingHeight, sector);
    for (const floor of sector.threeDFloors || []) {
      if (!floor.solid) continue;
      testPlane(floor.top, sector);
      testPlane(floor.bottom, sector);
    }
  };
  // Walls, floors and ceilings are only tested in the cells the ray crosses, stopping as
  // soon as every remaining cell is further away than the closest hit so far. A trace that
  // starts outside the level (a script spawning one) still gets the exhaustive sweep.
  const grid = traceGrid(state);
  const inside = origin.x >= grid.minX && origin.x <= grid.maxX && origin.y >= grid.minY && origin.y <= grid.maxY;
  if (inside) {
    const visited = vertical ? new Set() : null;
    forEachCellAlong(grid, origin.x, origin.y, direction.x, direction.y, range, (walls, cellSectors, exit, cellBrushes) => {
      if (!ignoreWalls) for (let index = 0; index < walls.length; index++) testWall(walls[index]);
      if (visited) for (let index = 0; index < cellSectors.length; index++) {
        const sector = cellSectors[index];
        if (visited.has(sector)) continue;
        visited.add(sector);
        testSector(sector);
      }
      for (let index = 0; index < cellBrushes.length; index++) testBrush(cellBrushes[index]);
      return nearest <= exit;
    });
    if (visited) for (let index = 0; index < grid.oversizedSectors.length; index++) {
      const sector = grid.oversizedSectors[index];
      if (!visited.has(sector)) testSector(sector);
    }
    for (let index = 0; index < grid.oversizedBrushes.length; index++) testBrush(grid.oversizedBrushes[index]);
    testTerrain();
    return nearest;
  }
  if (!ignoreWalls) for (let index = 0; index < state.walls.length; index++) testWall(state.walls[index]);
  if (Math.abs(vertical) > 1e-9) for (const sector of state.sectors) testSector(sector);
  for (const brush of state.brushTrace || []) testBrush(brush);
  testTerrain();
  return nearest;
}
/**
 * How far Doom's `P_CheckSight` looks: as far as the level reaches.
 *
 * Doom has no sight radius at all — a monster notices a player across a courtyard as readily as
 * one in the next room — and what keeps a monster's vision short is that every wall, step and
 * shut door between the two blocks the trace. Range is therefore geometry, not a distance.
 */
export const SIGHT_RANGE = 1 << 24;

/**
 * Where a thing looks from and is looked at: Doom's `z + height - height/4`, three quarters of
 * the way up its own body. Using it for both ends is what stops a monster on a floor below
 * seeing the player's feet over the edge of a step.
 */
export function sightEyeHeight(state, thing) {
  const height = entityHeight(thing) || 56;
  return floorAt(state, thing) + height - (height >> 2);
}

/**
 * Doom's P_CheckSight: within range, inside the field of view, and not hidden
 * behind solid geometry. `target` is the player or another monster, which is what
 * lets monsters notice whoever is shooting at them.
 *
 * The trace runs from eye to eye, so a two-sided line only lets the sight through while the
 * opening between the two sectors covers the height the sight line crosses it at: a shut door,
 * a raised ledge and a lowered ceiling all hide what is behind them, and a wall between two
 * rooms hides the player completely instead of being something to shoot at.
 */
export function canSeeTarget(state, entity, target, range = SIGHT_RANGE, fov = 360) {
  if (!target) return false;
  const ox = entity.x, oy = entity.y, oz = sightEyeHeight(state, entity);
  const dx = target.x - ox, dy = target.y - oy;
  const horizontal = Math.hypot(dx, dy);
  const dz = sightEyeHeight(state, target) - oz;
  const distance = Math.hypot(horizontal, dz);
  // Doom's `P_LookForPlayers` refuses a target behind the monster's back, except one close
  // enough to touch: `dist > MELEERANGE` is what makes the angle matter at all.
  if (fov < 360 && horizontal > 64) {
    const facing = (entity.angle || 0) * Math.PI / 180;
    const delta = Math.atan2(Math.sin(Math.atan2(dy, dx) - facing), Math.cos(Math.atan2(dy, dx) - facing));
    if (Math.abs(delta) > fov * Math.PI / 360) return false;
  }
  if (!(distance <= range)) return false;
  if (!(distance > 0)) return true;
  return geometryDistance(state, { x: ox, y: oy, z: oz },
    { x: dx / distance, y: dy / distance, z: dz / distance }, distance + .01) >= distance;
}

/** Who a monster is hunting: the thing that hurt it, or else the player. */
function targetOf(state, entity) {
  if (entity?.targetId && entity.targetId !== '$player') {
    const other = state.entities.find(candidate => candidate.id === entity.targetId && (candidate.health ?? 0) > 0);
    if (other) return other;
  }
  return state.player;
}

/**
 * Doom's `P_CheckMeleeRange`: in reach **and** in sight.
 *
 * The sight test is the whole point of it. Without it a monster whose target stood on the other
 * side of a wall walked into that wall and punched it for as long as the fight lasted.
 */
export function checkMeleeRange(state, entity, target = null, { ignoreVertical = false } = {}) {
  const who = target || targetOf(state, entity);
  if (!who) return false;
  const radius = who === state.player ? 16 : who.radius ?? 20;
  if (Math.hypot(who.x - entity.x, who.y - entity.y) >= 44 + radius) return false;
  const bottom = floorAt(state, entity), otherBottom = floorAt(state, who);
  if (!ignoreVertical && (otherBottom > bottom + entityHeight(entity) || otherBottom + entityHeight(who) < bottom)) return false;
  return canSeeTarget(state, entity, who, SIGHT_RANGE);
}
export function canSeePlayer(state, entity, range, fov = 360) {
  // A monster's sight is asked about several times in one frame — the See rule, the alert
  // rule and the hearing check — and answering it traces the geometry under the whole level.
  // Everything it depends on is compared here, and the memo is dropped at the start of every
  // frame so a door that opens is never missed.
  const player = state.player, memo = state.sightMemo ||= new Map();
  const previous = memo.get(entity.id);
  if (previous && previous.range === range && previous.fov === fov && previous.ex === entity.x &&
    previous.ey === entity.y && previous.ez === entity.z && previous.angle === entity.angle &&
    previous.px === player.x && previous.py === player.y && previous.pz === player.z) return previous.value;
  const value = canSeeTarget(state, entity, player, range, fov);
  memo.set(entity.id, { range, fov, ex: entity.x, ey: entity.y, ez: entity.z, angle: entity.angle,
    px: player.x, py: player.y, pz: player.z, value });
  return value;
}
// The sector the current noise came from, worked out once per shot rather than per object.
const noiseSectors = new WeakMap();
function noiseSector(state, noise) {
  const cached = noiseSectors.get(noise);
  if (cached && cached.sectors === state.sectors) return cached.sector;
  const sector = sectorAt(state.sectors, noise.x, noise.y);
  noiseSectors.set(noise, { sectors: state.sectors, sector });
  return sector;
}
export function canHearPlayer(state, entity) {
  const noise = state.playerNoise;
  // A shot is fired inside the actor step, which runs after the event rules that
  // ask this question, so a noise within the last couple of tics still counts.
  if (!noise || state.time - noise.time > .06) return false;
  if (entity.ambush && !canSeePlayer(state, entity, 65536)) return false;
  // Every object in the level asks this question on the tic a shot lands, so the two
  // sector lookups are cached: the noise stays put, and an object that has not moved
  // keeps the sector it reported a moment ago.
  const source = noiseSector(state, noise);
  const target = entitySector(state.sectors, entity);
  if (!source || !target) return !state.sectors.length && canSeePlayer(state, entity, 65536);
  if (state.soundFlood?.noise !== noise || state.soundFlood.revision !== state.worldRevision) {
    const sectors = sectorMapOf(state);
    const links = new Map();
    for (const wall of state.walls) {
      const a = sectors.get(wall.right?.sectorId), b = sectors.get(wall.left?.sectorId);
      if (!a || !b || a.id === b.id || Math.min(a.ceilingHeight, b.ceilingHeight) <= Math.max(a.floorHeight, b.floorHeight)) continue;
      for (const [from, to] of [[a.id, b.id], [b.id, a.id]]) {
        if (!links.has(from)) links.set(from, []);
        links.get(from).push({ to, blocks: wall.flags & 64 ? 1 : 0 });
      }
    }
    const reached = new Map([[source.id, 0]]), queue = [source.id];
    for (let i = 0; i < queue.length; i++) for (const { to, blocks } of links.get(queue[i]) || []) {
      const count = reached.get(queue[i]) + blocks;
      if (count > 1 || (reached.has(to) && reached.get(to) <= count)) continue;
      reached.set(to, count); queue.push(to);
    }
    state.soundFlood = { noise, revision: state.worldRevision, reached };
  }
  return state.soundFlood.reached.has(target.id);
}
/** The object that fired a missile: the player, or the monster entity. */
export function projectileSource(state, projectile) {
  if (!projectile?.ownerId || projectile.ownerId === '$player') return state.player;
  return state.entities.find(entity => entity.id === projectile.ownerId) || null;
}

// Doom's monster types, by the numbers its maps place them with, grouped by what
// `P_CheckMissileRange` asks of each of them.
const MELEE_MONSTERS = new Set([3002, 58, 3003, 69, 66]);   // demon, spectre, baron, hell knight, revenant
const ARCHVILE = 64, REVENANT = 66, LOST_SOUL = 3006, CYBERDEMON = 16, SPIDER_MASTERMIND = 7;

/**
 * Doom's `P_CheckMissileRange`: whether a monster may fire this tic.
 *
 * It begins with `P_CheckSight`, and that is the whole reason a monster stops firing: a target
 * it cannot see is a target it does not shoot at, so a wall between the two ends the attack
 * instead of collecting hitscan after hitscan that never leaves the room.
 *
 * `missile`/`melee` come from the actor's own states when the rule was generated; without them
 * the Doom thing number decides, which is what a campaign imported before the hints existed has.
 */
export function enemyAttackChance(state, entity, { missile = null, melee = null } = {}) {
  const target = targetOf(state, entity);
  if (!target) return false;
  const meleeOnly = missile === false || (missile === null && [3002, 58].includes(entity.doomType));
  // A monster with no missile state never rolls for one in Doom: its only attack is the melee,
  // so the honest answer is whether it is in reach of one.
  if (meleeOnly) return checkMeleeRange(state, entity, target);
  if (!canSeeTarget(state, entity, target, SIGHT_RANGE)) return false;
  // Doom's MF_JUSTHIT: a monster that was just hurt always fights back on its next chance.
  if (entity.justHit) { entity.justHit = false; return true; }
  let distance = Math.hypot(target.x - entity.x, target.y - entity.y) - 64;
  const hasMelee = melee === null ? MELEE_MONSTERS.has(entity.doomType) : Boolean(melee);
  if (!hasMelee) distance -= 128;
  // The archvile works at a distance and gives up past 896 units; the revenant refuses to fire
  // when it is close enough to punch instead.
  if (entity.doomType === ARCHVILE && distance > 14 * 64) return false;
  if (entity.doomType === REVENANT) {
    if (distance < 196) return false;
    distance = Math.floor(distance / 2);
  }
  if ([CYBERDEMON, SPIDER_MASTERMIND, LOST_SOUL].includes(entity.doomType)) distance = Math.floor(distance / 2);
  if (distance > 200) distance = 200;
  if (entity.doomType === CYBERDEMON && distance > 160) distance = 160;
  // P_Random() < dist means "hold fire", so the nearer the target the likelier the shot.
  return randomDamage(state, 1, 256) - 1 >= distance;
}
export function enemyHitscan(state, entity, action, onDamage, canHit) {
  if (entity.health <= 0 || !canSeePlayer(state, entity, action.range)) return;
  const origin = { x: entity.x, y: entity.y, z: floorAt(state, entity) + entityHeight(entity) / 2 + 8 };
  const dx = state.player.x - entity.x, dy = state.player.y - entity.y;
  const blurred = state.playerStats.invisible > 0 ? (randomDamage(state, 1, 256) - randomDamage(state, 1, 256)) * 45 / 256 * Math.PI / 180 : 0;
  const angle = Math.atan2(dy, dx) + blurred;
  const pitch = monsterAimPitch(state, entity, origin, angle, action.range, canHit);
  for (let i = 0; i < (action.pellets ?? 1); i++) {
    const offset = action.spread ? (randomDamage(state, 1, 256) - randomDamage(state, 1, 256)) * action.spread / 256 * Math.PI / 180 : 0;
    const direction = { x: Math.cos(angle + offset) * Math.cos(pitch), y: Math.sin(angle + offset) * Math.cos(pitch), z: Math.sin(pitch) };
    const target = monsterShotTarget(state, entity, origin, direction, action.range, canHit);
    const damage = randomDamage(state, action.damage, action.diceSides);
    // Doom's `P_LineAttack` passes the puff as the inflictor, so `ApplyKickback` shoves what it hit
    // away from the shooter. Without a thrust direction a bullet moved nothing — a hitscan hit was
    // the one damage source in the engine that did not push.
    if (target === state.player) damagePlayer(state, damage, 'front', { x: direction.x, y: direction.y });
    // The direction travels with the hit so the target is shoved away from the shooter, as Doom's
    // kickback does; a caller that does not take it simply ignores the extra argument.
    else if (target && onDamage) onDamage(target, damage, entity, { x: direction.x, y: direction.y, z: direction.z });
    else if (target) target.health = Math.max(0, target.health - damage);
  }
}
// The eight directions a monster can step in, in the order Doom tries them.
const ENEMY_DIRECTIONS = Array.from({ length: 8 }, (unused, index) => ({ x: Math.cos(index * Math.PI / 4), y: Math.sin(index * Math.PI / 4) }));
const DOOM_ENEMY_DIRECTIONS = ENEMY_DIRECTIONS.map(({ x, y }) => ({
  x: Math.round(x * 65536) / 65536, y: Math.round(y * 65536) / 65536,
}));
const ENEMY_SEARCH = [0, 1, 7, 2, 6, 3, 5, 4];

/** Doom's `FLOATSPEED`: four map units a tic, the rate a flying monster rises or sinks. */
const FLOAT_SPEED = 4 * 35;

/**
 * Doom's `MaxDropOffHeight`: how deep a ledge a walking monster may step over.
 *
 * `P_TryMove` refuses a move whose body box spans a drop deeper than this, which is why a
 * Zombieman on a raised ledge walks along it to the stairs instead of off the cliff.
 */
const MAX_DROPOFF = 24;

/**
 * Whether a monster flies: Doom's `MF_FLOAT`.
 *
 * A flying thing ignores floor steps when it moves (`P_TryMove` waives the 24-unit limit for
 * `FLOAT`), needs only the air above it rather than a room it fits in, and hovers towards its
 * target instead of standing on the floor. `A_ChangeFlag` overrides the actor's own flag.
 */
export function enemyFloats(entity) {
  const overrides = entity?.actorFlags;
  if (overrides) for (const name of Object.keys(overrides)) {
    if (name.toLowerCase() === 'float') return Boolean(overrides[name]);
  }
  return entity?.floating === true;
}

/**
 * Rises or sinks towards the target's middle, as `P_Move` does for a float monster.
 *
 * Doom only floats while the target is under it (`dist < delta*3`), which is why a Cacodemon
 * closes in near the floor and lifts as it arrives. The floor under it and the ceiling above
 * it stop it; a room with no ceiling above the thing's height leaves it where it is.
 */
function floatTowards(state, entity, target, distance, floor, dt) {
  const sector = sectorAt(state.sectors, entity.x, entity.y);
  const height = entity.height ?? 56;
  const rate = FLOAT_SPEED * dt;
  const delta = floorAt(state, target) + entityHeight(target) / 2 - floor;
  let height2 = floor;
  if (delta < 0 && distance < -delta * 3) height2 = Math.max(sector?.floorHeight ?? floor, floor - rate);
  else if (delta > 0 && distance < delta * 3) {
    const ceiling = sector ? sector.ceilingHeight : floor + height;
    height2 = Math.min(Math.max(floor, ceiling - height), floor + rate);
  }
  if (height2 === entity.z) return false;
  entity.z = height2;
  return true;
}

export function advanceDoomFloat(state, entity, target) {
  if (!entity.doomFloatChase || !enemyFloats(entity) || entity.inFloat || entity.skullfly || !target) return;
  const sectors = sectorMapOf(state);
  const ground = Math.max(sectorAt(state.sectors, entity.x, entity.y)?.floorHeight ?? 0,
    ...(entity.doomFloorSectors || []).map(id => sectors.get(id)?.floorHeight ?? -Infinity));
  const z = floorAt(state, entity);
  if (z === ground) return;
  const moved = floatTowards(state, entity, target, Math.hypot(target.x - entity.x, target.y - entity.y), z, 1 / 35);
  if (entity.z < ground) entity.z = ground;
  if (moved || entity.z !== z)
    state.physics?.teleport(entity.id, entity.x, entity.y, entity.z);
}

export function segmentBoxInterval(start, end, x, y, radius) {
  if (Math.max(start.x, end.x) <= x - radius || Math.min(start.x, end.x) >= x + radius ||
      Math.max(start.y, end.y) <= y - radius || Math.min(start.y, end.y) >= y + radius) return null;
  const dx = end.x - start.x, dy = end.y - start.y;
  if (dx && dy) {
    const side = (y - start.y) * dx - (x - start.x) * dy;
    const extent = radius * (Math.abs(dx) + Math.abs(dy));
    if (side - extent >= -1 / 65536 || side + extent < -1 / 65536) return null;
  }
  let near = 0, far = 1;
  for (const [origin, delta, min, max] of [
    [start.x, end.x - start.x, x - radius, x + radius],
    [start.y, end.y - start.y, y - radius, y + radius],
  ]) {
    if (Math.abs(delta) < 1e-12) {
      if (origin <= min || origin >= max) return null;
      continue;
    }
    const a = (min - origin) / delta, b = (max - origin) / delta;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return null;
  }
  return [near, far];
}

/**
 * The planes of Doom's body box at a position: the highest floor it touches (`floorz`), the
 * lowest one (`dropoffz`) and the lowest ceiling. A monster standing at the rim of a ledge
 * touches both floors, and the gap between them is what decides whether it may step.
 */
export function doomBodyPlanes(state, x, y, radius) {
  const sector = sectorAt(state.sectors, x, y);
  if (!sector) return null;
  const sectors = sectorMapOf(state);
  let floor = sector.floorHeight, dropOff = sector.floorHeight, ceiling = sector.ceilingHeight;
  for (const wall of state.walls) {
    if (wall.solid || !segmentBoxInterval(wall.start, wall.end, x, y, radius)) continue;
    const front = sectors.get(wall.right?.sectorId), back = sectors.get(wall.left?.sectorId);
    if (!front || !back) continue;
    floor = Math.max(floor, front.floorHeight, back.floorHeight);
    dropOff = Math.min(dropOff, front.floorHeight, back.floorHeight);
    ceiling = Math.min(ceiling, front.ceilingHeight, back.ceilingHeight);
  }
  return { floor, dropOff, ceiling };
}

export function doomWallBlocksBody(state, wall, x, y, radius, bottom, height, monsters = false, maxStep = 24) {
  const interval = segmentBoxInterval(wall.start, wall.end, x, y, radius);
  if (!interval) return false;
  if (wall.openings?.length && wallOpeningCoversBody(wall.openings, (interval[0] + interval[1]) / 2,
    (interval[1] - interval[0]) / 2, bottom, bottom + height)) return false;
  if (wall.solid || (wall.flags & (monsters ? 3 : 1))) return true;
  const sectors = sectorMapOf(state);
  const front = sectors.get(wall.right?.sectorId), back = sectors.get(wall.left?.sectorId);
  if (!front || !back) return false;
  const floor = Math.max(front.floorHeight, back.floorHeight), ceiling = Math.min(front.ceilingHeight, back.ceilingHeight);
  // `maxStep` is a walker's step allowance (`MaxStepHeight`, 24). A missile gets none: GZDoom's
  // `P_TryMove` sends a `MF_MISSILE` that would climb a step to the impact path instead, so a
  // rocket detonates on the riser rather than inside the platform above it.
  return floor - bottom > maxStep || ceiling - bottom < height || ceiling - floor < height;
}

/**
 * The direction `P_NewChaseDir` gives a monster that is hanging over a ledge.
 *
 * For every two-sided line under its body with a drop beyond it, Doom adds 32 units along
 * the normal of the safe side, so the monster turns away from the edge instead of walking
 * over it. Only lines it literally stands on count: one side must be its own floor, the
 * other more than `MaxDropOffHeight` below.
 */
function ledgePush(state, entity, radius, standingFloor) {
  const sectors = sectorMapOf(state);
  let x = 0, y = 0;
  for (const wall of state.walls) {
    if (wall.solid || !segmentBoxInterval(wall.start, wall.end, entity.x, entity.y, radius)) continue;
    const front = sectors.get(wall.right?.sectorId), back = sectors.get(wall.left?.sectorId);
    if (!front || !back) continue;
    const stands = floor => Math.abs(floor - standingFloor) < 1e-6;
    const drops = floor => floor < standingFloor - MAX_DROPOFF;
    // `(-dy, dx)` is the normal that points at the line's front (right) side.
    const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length, ny = dx / length;
    if (stands(back.floorHeight) && drops(front.floorHeight)) { x -= nx * 32; y -= ny * 32; }
    else if (stands(front.floorHeight) && drops(back.floorHeight)) { x += nx * 32; y += ny * 32; }
  }
  return x || y ? { x, y } : null;
}

export function moveEnemy(state, entity, speed, dt, target = state.player, { doomChase = false, newDirection = false } = {}) {
  if (entity.health <= 0 || speed <= 0 || dt <= 0) return;
  const angle = Math.atan2(target.y - entity.y, target.x - entity.x);
  const distance = Math.hypot(target.x - entity.x, target.y - entity.y);
  const radius = entity.radius ?? 16;
  const targetRadius = target === state.player ? 16 : target.radius ?? 20;
  const step = doomChase ? speed * dt : Math.min(speed * dt, Math.max(0, distance - radius - targetRadius));
  if (!step) return;
  // Every monster is moved every frame, so this stays allocation-free apart from one
  // small origin object: no candidate arrays, no Sets and no sector scans per wall.
  const flying = enemyFloats(entity);
  if (flying && !Number.isFinite(entity.z)) entity.z = floorAt(state, entity);
  if (flying && doomChase) entity.doomFloatChase = true;
  if (doomChase && !flying) entity.doomGroundChase = true;
  const entityFloor = floorAt(state, entity);
  // Doom's `floorz`/`dropoffz` under the monster's own body: when the box reaches a floor more
  // than `MaxDropOffHeight` below the one it stands on, it is hanging over a ledge and has to
  // turn away instead of stepping over.
  const standing = doomChase && !flying && state.sectors.length
    ? doomBodyPlanes(state, entity.x, entity.y, radius) : null;
  const hanging = Boolean(standing && standing.floor - standing.dropOff > MAX_DROPOFF &&
    entityFloor <= standing.floor + 1e-6);
  // `P_NewChaseDir` turns a monster at the rim away from it, and that single step — not any
  // ordinary step — may be taken while the body still spans the drop (`MF5_AVOIDINGDROPOFF`).
  const push = hanging ? ledgePush(state, entity, radius, entityFloor) : null;
  let avoiding = false;
  const hovered = flying && !doomChase && floatTowards(state, entity, target, distance, entityFloor, dt);
  // A flyer's own height is what its body occupies; a walker's is the floor it stands on.
  const floor = flying ? entity.z : entityFloor;
  // Doom refuses a step into an opening smaller than the thing itself (`P_CheckPosition`:
  // `ceilingz - floorz < thing->Height`), and a walker's head is its own height above the floor.
  // A hard-coded 56 let a 110-unit Cyberdemon and the 64-unit Arachnotron and Baron walk into
  // passages they do not fit in.
  const bodyHeight = entityHeight(entity) || 56;
  const origin = { x: entity.x, y: entity.y, z: floor + bodyHeight / 2 };
  let previous = state.enemyMoves.get(entity.id) || (doomChase ? { direction: 0, remaining: 0 } : null);
  const toward = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
  let reverse = previous && previous.direction < 8 ? (previous.direction + 4) % 8 : -1;
  const sectors = sectorMapOf(state);
  const directions = doomChase ? DOOM_ENEMY_DIRECTIONS : ENEMY_DIRECTIONS;
  // A step away from a ledge takes one tic, so the monster re-reads the rim instead of
  // striding off with the random step budget `P_TryWalk` hands out.
  let oneStep = false;
  const bodyBlocked = (x, y, bottom) => {
    for (const other of state.entities) {
      if (other !== entity && other.type === 'enemy' && other.solid !== false &&
          floorAt(state, other) < bottom + bodyHeight && floorAt(state, other) + entityHeight(other) > bottom &&
          Math.abs(other.x - x) < radius + (other.radius ?? 16) &&
          Math.abs(other.y - y) < radius + (other.radius ?? 16)) {
        const alreadyOverlapping = Math.abs(other.x - entity.x) < radius + (other.radius ?? 16) &&
          Math.abs(other.y - entity.y) < radius + (other.radius ?? 16);
        if (doomChase && alreadyOverlapping &&
            Math.hypot(other.x - x, other.y - y) > Math.hypot(other.x - entity.x, other.y - entity.y)) continue;
        return true;
      }
    }
    return doomChase && state.playerStats?.health > 0 &&
      floorAt(state, state.player) < bottom + bodyHeight && floorAt(state, state.player) + entityHeight(state.player) > bottom &&
      Math.abs(state.player.x - x) < radius + 16 && Math.abs(state.player.y - y) < radius + 16;
  };
  const walkable = index => {
    const direction = directions[index];
    if (geometryDistance(state, origin, direction, step + radius, true,
      { ignoreWalls: doomChase }) < step + radius) return false;
    const x = entity.x + direction.x * step, y = entity.y + direction.y * step;
    const sector = sectorAt(state.sectors, x, y);
    let openingFloor = sector?.floorHeight ?? floor, openingCeiling = sector?.ceilingHeight ?? Infinity;
    let openingDropOff = openingFloor;
    const floorSectors = flying && doomChase ? new Set(sector ? [sector.id] : []) : null;
    if (state.sectors.length) {
      if (!sector) return false;
      // A walker needs a room it fits in and no step it cannot climb. A flyer only needs the
      // air it occupies: the pit under it and the floor on the far side are not in its way.
      if (flying ? !doomChase && sector.ceilingHeight - floor < bodyHeight
        : sector.ceilingHeight - sector.floorHeight < bodyHeight ||
          (doomChase ? sector.floorHeight - entityFloor > 24 : Math.abs(sector.floorHeight - entityFloor) > 24)) return false;
    }
    // The next step's ground is the higher of the sector and any model surface over it, so a
    // monster walks up a slope and is stopped by a cliff instead of wading into it.
    if (!flying && state.terrainSurface) {
      const ground = floorAt(state, { x, y });
      if (Math.abs(ground - entityFloor) > 24) return false;
    }
    if (bodyBlocked(x, y, floor)) return false;
    for (const wall of state.walls) {
      const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
      let t = Math.max(0, Math.min(1, ((x - wall.start.x) * dx + (y - wall.start.y) * dy) / (dx * dx + dy * dy)));
      const distance = Math.hypot(x - wall.start.x - t * dx, y - wall.start.y - t * dy);
      const interval = doomChase ? segmentBoxInterval(wall.start, wall.end, x, y, radius) : null;
      if (doomChase ? !interval : distance >= radius) continue;
      const halfWidth = interval ? (interval[1] - interval[0]) / 2 :
        Math.sqrt(radius ** 2 - distance ** 2) / Math.hypot(dx, dy);
      if (interval) t = (interval[0] + interval[1]) / 2;
      // A hole that covers the body's whole height is a doorway the monster walks through; a
      // hole that covers only part of it is not. Every check below is about this line being a
      // wall at this spot, so a doorway skips all of them.
      if (wall.openings?.length && wallOpeningCoversBody(wall.openings, t, halfWidth, floor, floor + bodyHeight)) continue;
      if (wall.flags & 2) {
        if (doomChase) return false;
        // ML_BLOCKMONSTERS: stop a step that crosses the line or closes in on it, but let a
        // monster that starts beside one walk away.
        const length = Math.hypot(dx, dy) || 1;
        const before = ((entity.x - wall.start.x) * dy - (entity.y - wall.start.y) * dx) / length;
        const after = ((x - wall.start.x) * dy - (y - wall.start.y) * dx) / length;
        if (Math.sign(before) !== Math.sign(after) || Math.abs(after) < Math.abs(before)) return false;
      }
      const front = sectors.get(wall.right?.sectorId), back = sectors.get(wall.left?.sectorId);
      if (doomChase && !wall.solid && front && back) {
        openingFloor = Math.max(openingFloor, front.floorHeight, back.floorHeight);
        openingDropOff = Math.min(openingDropOff, front.floorHeight, back.floorHeight);
        openingCeiling = Math.min(openingCeiling, front.ceilingHeight, back.ceilingHeight);
        if (flying) {
          floorSectors.add(front.id); floorSectors.add(back.id);
          continue;
        }
      }
      if (!wall.solid && front && back && (flying
        ? Math.min(front.ceilingHeight, back.ceilingHeight) - floor >= bodyHeight
        : Math.min(front.ceilingHeight, back.ceilingHeight) - Math.max(front.floorHeight, back.floorHeight) >= bodyHeight &&
          Math.max(front.floorHeight, back.floorHeight) - entityFloor <= 24)) continue;
      if (!wall.solid && !front && !back) continue;
      return false;
    }
    if (doomChase && !flying && (openingFloor - entityFloor > 24 || openingCeiling - openingFloor < bodyHeight)) return false;
    // `P_TryMove`: a walking monster refuses a step whose body box spans a drop deeper than
    // `MaxDropOffHeight`, so it stops at the rim instead of walking off. A monster that already
    // hangs over one may still step along it or back onto safe ground — GZDoom's
    // `MF5_AVOIDINGDROPOFF` — as long as the step takes nothing further down.
    if (doomChase && !flying && openingFloor - openingDropOff > MAX_DROPOFF &&
        !(avoiding && openingFloor >= standing.floor - MAX_DROPOFF &&
          openingDropOff >= standing.dropOff - MAX_DROPOFF)) return false;
    if (flying && doomChase) {
      if (openingCeiling - openingFloor < bodyHeight) return false;
      if (openingFloor - floor > 24 || openingCeiling - floor < bodyHeight) {
        const next = floor + (floor < openingFloor ? 4 : -4);
        const currentSector = sectorAt(state.sectors, entity.x, entity.y);
        if (next < (currentSector?.floorHeight ?? -Infinity) ||
            next + bodyHeight > (currentSector?.ceilingHeight ?? Infinity) ||
            bodyBlocked(entity.x, entity.y, next)) return false;
        entity.z = next;
        entity.inFloat = true;
      } else {
        entity.inFloat = false;
        entity.doomFloorSectors = [...floorSectors];
        entity.x = x; entity.y = y;
      }
    } else {
      entity.x = x; entity.y = y;
    }
    if (!doomChase) entity.angle = index * 45;
    // A step that happened is the answer the `enemyBlocked` condition asks for.
    state.enemyBlocked?.delete(entity.id);
    state.enemyMoves.set(entity.id, { direction: index, remaining: !newDirection && previous?.direction === index && previous.remaining > 0
      ? previous.remaining - step : doomChase ? (oneStep ? step : speed / 35 * (doomRandomByte(state, 'TryWalk') & 15))
        : speed * (4 / 35) * randomDamage(state, 1, 16) });
    if (flying) {
      // A flyer keeps its own height; teleporting it to the sector floor is what pinned it
      // to the ground and made it walk through a level it was supposed to fly over.
      state.physics?.teleport(entity.id, entity.x, entity.y, entity.z);
    } else {
      // A walker stands on the ground where it arrived: the highest floor under its body box, the
      // way GZDoom's `P_TryMove` stands the thing on `tmfloorz`. The sector under its centre is
      // only part of that — the box straddles a step for a tic or two before the centre crosses,
      // and standing on the lower floor dropped the monster 8 units behind the reference — so the
      // highest crossing floor (`openingFloor`) is the floor, with any terrain, model surface or
      // solid 3D floor over the spot raised through `floorAt`.
      const ground = Math.max(openingFloor, floorAt(state, { x, y, elevation: entity.elevation || 0 }));
      entity.z = ground;
      state.physics?.teleport(entity.id, x, y, ground);
    }
    return true;
  };
  // Keep a direction that still has ground to cover, otherwise search from the way the
  // target lies, and try the opposite of the last direction last.
  if (!newDirection && previous?.remaining > 0 && previous.direction < 8 && previous.direction !== reverse) {
    if (walkable(previous.direction)) return;
    const direction = directions[previous.direction];
    if (doomChase && direction && state.walls.some(wall => wall.special &&
        segmentBoxInterval(wall.start, wall.end, entity.x + direction.x * step, entity.y + direction.y * step, radius))) {
      // P_Move clears movedir on a special before NewChaseDir chooses its reversal.
      previous = { ...previous, direction: 8 };
      state.enemyMoves.set(entity.id, previous);
      reverse = -1;
    }
  }
  if (doomChase) {
    // killough 11/98: a monster hanging over a drop turns away from it instead of walking off,
    // and the avoidance step skips the turn-around and the old direction.
    const dx = push ? push.x : target.x - entity.x, dy = push ? push.y : target.y - entity.y;
    let horizontal = dx > 10 ? 0 : dx < -10 ? 4 : -1;
    let vertical = dy > 10 ? 2 : dy < -10 ? 6 : -1;
    avoiding = oneStep = Boolean(push);
    const attempted = new Set();
    // `P_DoNewChaseDir` waives the turn-around rule while it is moving a monster off a ledge.
    const tryDirection = index => {
      if (index < 0 || index >= 8 || (index === reverse && !avoiding) || attempted.has(index)) return false;
      attempted.add(index);
      return walkable(index);
    };
    if (horizontal >= 0 && vertical >= 0) {
      const diagonal = horizontal === 0 ? (vertical === 2 ? 1 : 7) : (vertical === 2 ? 3 : 5);
      if (tryDirection(diagonal)) return;
    }
    if (!push && (doomRandomByte(state, 'NewChaseDir') > 200 || Math.abs(dy) > Math.abs(dx)))
      [horizontal, vertical] = [vertical, horizontal];
    if (tryDirection(horizontal) || tryDirection(vertical) || (!push && previous && tryDirection(previous.direction))) return;
    const order = [0, 7, 6, 5, 4, 3, 2, 1];
    if (!(doomRandomByte(state, 'NewChaseDir') & 1)) order.reverse();
    for (const index of order) if (tryDirection(index)) return;
    avoiding = oneStep = false;
  } else {
    for (const offset of ENEMY_SEARCH) {
      const index = (toward + offset) % 8;
      if (index === reverse) continue;
      if (walkable(index)) return;
    }
  }
  if (reverse >= 0 && walkable(reverse)) return;
  if (doomChase) state.enemyMoves.set(entity.id, { direction: 8,
    remaining: (previous?.remaining ?? 0) - (newDirection ? 0 : step) });
  // Every direction was refused: the monster is standing against something. A rule reads this to
  // sidestep, open a door or give up, which is the whole point of knowing.
  (state.enemyBlocked ||= new Set()).add(entity.id);
  // A flyer that is boxed in still hovers towards its target, which is what lifts a Cacodemon
  // over the ledge it cannot climb.
  if (hovered) state.physics?.teleport(entity.id, entity.x, entity.y, entity.z);
}
export function launchProjectile(state, action, owner) {
  if (state.projectiles.length >= 256) throw new Error('Projectile limit exceeded');
  const { angleOffset = 0, spawnOffset = 0, spawnHeight = 0, pitchOffset = 0, seeker = false, ...shot } = action;
  const origin = owner || state.player;
  // A weapon can fire from beside the player instead of through the middle, and a
  // mod can raise or lower the spawn point (A_FireCustomMissile's spawnofs/spawnheight).
  const facing = owner ? Math.atan2(state.player.y - owner.y, state.player.x - owner.x) : state.player.angle;
  const side = facing - Math.PI / 2;
  const x = origin.x + Math.cos(side) * spawnOffset, y = origin.y + Math.sin(side) * spawnOffset;
  // `P_SpawnPlayerMissile` puts a shot at `Center + AttackOffset(-4)` = 32 units above the feet,
  // the same height a monster's missile leaves at — 40 cleared ledges a Doom rocket hits.
  const z = floorAt(state, origin) + 32 + spawnHeight;
  const aim = owner ? facing : state.player.angle;
  const angle = angleOffset ? aim + angleOffset * Math.PI / 180 : aim;
  const pitch = owner
    ? Math.atan2(floorAt(state, state.player) + 32 - z, Math.hypot(state.player.x - x, state.player.y - y))
    : Math.max(-1.4, Math.min(1.4, state.player.pitch + pitchOffset * Math.PI / 180));
  const projectile = { id: ++state.projectileSequence, ownerId: owner?.id || '$player', x, y, z,
    dx: Math.cos(angle) * Math.cos(pitch), dy: Math.sin(angle) * Math.cos(pitch), dz: Math.sin(pitch),
    age: 0, spawnTic: Math.floor((state.time || 0) * 35 + 1e-6), ...shot };
  // A seeking missile locks onto the nearest enemy the player is looking at.
  if (seeker && !owner) projectile.tracerId = lockOn(state)?.id || null;
  state.projectiles.push(projectile);
  state.lastShot = owner ? state.lastShot : { time: state.time, hits: [] };
  if (!owner) state.playerNoise = { time: state.time, x: origin.x, y: origin.y };
  return projectile;
}

/** The enemy a homing shot should follow: nearest to the aim line, in front. */
function lockOn(state) {
  const player = state.player, eye = floorAt(state, player) + 48;
  let best = null, bestDistance = 1024;
  for (const entity of state.entities) {
    if (entity.type !== 'enemy' || (entity.health ?? 0) <= 0) continue;
    const distance = Math.hypot(entity.x - player.x, entity.y - player.y);
    if (distance >= bestDistance) continue;
    const off = Math.abs(Math.atan2(Math.sin(Math.atan2(entity.y - player.y, entity.x - player.x) - player.angle),
      Math.cos(Math.atan2(entity.y - player.y, entity.x - player.x) - player.angle)));
    if (off > 20 * Math.PI / 180) continue;
    if (geometryDistance(state, { x: player.x, y: player.y, z: eye },
      { x: (entity.x - player.x) / (distance || 1), y: (entity.y - player.y) / (distance || 1), z: 0 }, distance) < distance) continue;
    best = entity; bestDistance = distance;
  }
  return best;
}
/**
 * Moves every projectile. `onDeath` runs where a shot lands: the actor runtime
 * passes its Death-state handler so a missile explodes from its own definition.
 */
function moveDoomProjectile(state, projectile, dt, targets, canCollide) {
  const radius = projectile.collisionRadius ?? 0, height = projectile.height ?? 0;
  const moveX = projectile.dx * projectile.speed * dt, moveY = projectile.dy * projectile.speed * dt;
  const steps = 1 + Math.floor(Math.max(Math.abs(moveX), Math.abs(moveY)) / Math.max(1, radius - 1));
  for (let step = 0; step < steps; step++) {
    const x = projectile.x + moveX / steps, y = projectile.y + moveY / steps;
    for (const entity of targets) {
      if (!canCollide(entity)) continue;
      const reach = radius + (entity === state.player ? 16 : entity.radius ?? 20);
      const bottom = floorAt(state, entity);
      if (Math.abs(entity.x - x) < reach && Math.abs(entity.y - y) < reach &&
          projectile.z <= bottom + entityHeight(entity) && projectile.z + height >= bottom) return { target: entity, collided: true };
    }
    if (state.walls.some(wall => doomWallBlocksBody(state, wall, x, y, radius, projectile.z, height, false, 0))) {
      return { target: null, collided: true };
    }
    projectile.x = x; projectile.y = y;
  }
  const planes = doomBodyPlanes(state, projectile.x, projectile.y, radius);
  const z = projectile.z + projectile.dz * projectile.speed * dt;
  projectile.z = planes ? Math.max(planes.floor, Math.min(planes.ceiling - height, z)) : z;
  return { target: null, collided: Boolean(planes && (z <= planes.floor || z + height > planes.ceiling)) };
}

export function advanceProjectiles(state, dt, onDeath, onDamage, canDamage = () => true,
  canCollide = entity => entity.type === 'enemy' || entity === state.player, { nativeDt = dt } = {}) {
  // `onDamage(entity, amount, source, damageType)` lets the actor runtime apply
  // pain, infighting and damage-type factors; without it the engine still lowers health.
  const hurt = (entity, amount, source, damageType, inflictor) => {
    if (entity === state.player) {
      damagePlayer(state, amount, 'front', inflictor ? { x: entity.x - inflictor.x, y: entity.y - inflictor.y } : null);
      return;
    }
    if (onDamage) onDamage(entity, amount, source, damageType, inflictor);
    else entity.health = Math.max(0, (entity.health ?? 20) - amount);
  };
  const survivors = [];
  for (const projectile of state.projectiles) {
    const elapsed = projectile.actorId ? nativeDt : dt;
    if (!(elapsed > 0)) { survivors.push(projectile); continue; }
    const travel = projectile.speed * elapsed;
    let nearest = geometryDistance(state, projectile, { x: projectile.dx, y: projectile.dy, z: projectile.dz }, travel);
    let target = null;
    // A player missile hits monsters; a monster missile hits the player and other
    // monsters, which is how a stray rocket starts an infight.
    const fromPlayer = !projectile.ownerId || projectile.ownerId === '$player';
    const targets = state.entities.filter(entity => entity.type !== 'player' && !entity.removed &&
      entity.id !== projectile.ownerId && (projectile.actorId || entity.type !== 'enemy' || entity.health > 0));
    if (!fromPlayer && state.playerStats.health > 0) targets.push(state.player);
    const native = projectile.actorId && state.sectors.length && !state.terrainSurface && !state.brushTrace?.length;
    if (native) {
      const moved = moveDoomProjectile(state, projectile, elapsed, targets, canCollide);
      target = moved.target; nearest = moved.collided ? 0 : travel;
    } else for (const entity of targets) {
      if (!canCollide(entity)) continue;
      const direction = { x: projectile.dx, y: projectile.dy, z: projectile.dz };
      const distance = projectile.actorId
        ? monsterTargetDistance(state, projectile, direction, entity, nearest, false,
          (entity === state.player ? 16 : entity.radius ?? 20) + (projectile.collisionRadius ?? 0), projectile.height ?? 0)
        : entityDistance(state, projectile, direction, entity, nearest);
      if (distance !== null) { nearest = distance; target = entity; }
    }
    if (!native) {
      projectile.x += projectile.dx * nearest; projectile.y += projectile.dy * nearest; projectile.z += projectile.dz * nearest;
    }
    projectile.age += elapsed;
    // Hexen's Centaur Lord shield: a missile that reaches a reflective thing turns around and flies
    // back the way it came, owned now by the thing it bounced off, exactly as `bReflective` does.
    if (target && target.reflective && target !== state.player) {
      projectile.dx = -projectile.dx; projectile.dy = -projectile.dy; projectile.dz = -projectile.dz;
      projectile.ownerId = target.id;
      projectile.age = 0;
      if (projectile.sound) soundEvent(state, projectile.sound, .7, projectile);
      survivors.push(projectile);
      continue;
    }
    if (target || nearest < travel) {
      const source = projectileSource(state, projectile);
      const hit = entity => hurt(entity, projectile.actorId
        ? projectile.damage * (1 + (doomRandomByte(state, 'MissileDamage') & 7))
        : randomDamage(state, projectile.damage, projectile.diceSides), source, projectile.damageType, projectile);
      if (target && canDamage(target, source)) hit(target);
      if (projectile.radius > 0 && !projectile.actorId) {
        const victims = [...state.entities.filter(e => e.type === 'enemy' && e.health > 0), ...(state.playerStats.health > 0 ? [state.player] : [])];
        for (const entity of victims) {
          const z = floorAt(state, entity) + 28, distance = Math.hypot(entity.x - projectile.x, entity.y - projectile.y, z - projectile.z);
          if (distance >= projectile.radius) continue;
          const direction = { x: (entity.x - projectile.x) / (distance || 1), y: (entity.y - projectile.y) / (distance || 1), z: (z - projectile.z) / (distance || 1) };
          const start = { x: projectile.x - projectile.dx * .1, y: projectile.y - projectile.dy * .1, z: projectile.z - projectile.dz * .1 };
          if (geometryDistance(state, start, direction, distance + .1) < distance) continue;
          // GZDoom's `P_RadiusAttack`: `points = bombdamage * (1 - len / bombdistance)`. The
          // radius is how far the blast reaches, never how hard it hits — using it as the damage
          // made a "damage 20, radius 128" rocket deal up to 128 in the splash.
          const amount = Math.max(0, Math.round(projectile.damage * (projectile.radius - distance) / projectile.radius));
          hurt(entity, amount, source, projectile.damageType);
        }
      }
      if (projectile.sound) soundEvent(state, projectile.sound, .7, projectile);
      if (projectile.impactClipId) {
        if (state.impacts.length >= 256) state.impacts.shift();
        state.impacts.push({ id: `impact_${projectile.id}`, x: projectile.x, y: projectile.y, z: projectile.z, clipId: projectile.impactClipId, start: state.time });
      }
      // The missile's own Death states carry its explosion (A_Explode) and the BFG
      // spray, so they run where the shot lands.
      if (projectile.actorId) onDeath?.(projectile);
    } else if (projectile.age < 8) survivors.push(projectile);
  }
  state.projectiles = survivors;
}
