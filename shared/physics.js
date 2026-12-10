import { entitySector, sectorAt, sectorGeometry, sectorShapes } from './sectors.js';
import { floorHeightAt } from './three-d-floors.js';
import {
  PLAYER_CYLINDER, SURFACE_REACH, WORLD_UP, dot as dotMap, playerBasis, surfaceKind, upVector,
} from './gravity.js';
import { actorOf } from './actor-runtime.js';
import { doomBodyPlanes, doomWallBlocksBody } from './combat.js';
import { tiltQuaternion } from './source-motion.js';
import { wedgeCorners } from './ramp.js';
import { SV_STEPSIZE, categorizePosition, playerMove } from './try-player-move.js';
import { modelAssetTriangles } from './model-geometry.js';
import { modelColliderShapes } from './model-collider.js';
import { brushPolygons, brushPolygonTriangles, isWaterBrush } from './brushes.js';
import { buoyancyFraction, currentAt, swimLevel, swimTarget, waterAt, waterVolumes } from './water.js';
import { wallFaceTriangles } from './wall-openings.js';

export const PHYSICS_SCALE = 64;
export const FIXED_STEP = 1 / 60;

/**
 * Doom's gravity, in map units per second squared.
 *
 * `sv_gravity` is 800 and `AActor::GetGravity` multiplies it by 0.00125, which comes to one
 * map unit per tic squared; at 35 tics that is 1225 units a second. The player used to fall
 * at 9.81 m/s², which in this scale is 627.8 — exactly half, so every drop took the square
 * root of two times as long as it does in Doom.
 */
export const DOOM_GRAVITY = 35 * 35;

/**
 * The gravity the collision world runs at, in metres per second squared: Doom's, converted.
 *
 * This was 9.81 — half of Doom's gravity — so every dynamic body (a crate, a barrel, debris, and
 * the buoyancy push that balances against it) fell at the wrong rate while the player, integrated
 * by hand from `DOOM_GRAVITY`, fell at the right one. Buoyancy uses this same constant, so a body's
 * resting depth is unchanged by the correction.
 */
export const GRAVITY_MS2 = DOOM_GRAVITY / PHYSICS_SCALE;

/** `DIST_EPSILON`: how far short of a surface a sweep is allowed to stop. */
const DIST_EPSILON = 1 / 32;
/** A move shorter than this, in world units, is the controller declining to move at all. */
const BLOCK_TOLERANCE = 1 / PHYSICS_SCALE;
/** Moving less than this share of what was asked for is being stopped, not merely slowed. */
const BLOCK_FRACTION = 0.25;
/**
 * How much further than `move + radius` a player sweep ray is cast, as a fraction: 0.15 reaches a
 * surface 81 degrees to the move. Only the ray has to be this generous — its hit is then tested
 * against what the sphere can actually touch, so a longer cast cannot invent a collision.
 */
const SWEEP_REACH = .15;
/** Vertical movement above this means the capsule climbed a step rather than hitting a wall. */
const STEP_TOLERANCE = 1 / PHYSICS_SCALE;

/** GZDoom doubles gravity on the tic a player runs off a ledge (`AActor::FallAndSink`). */
const LEDGE_GRAVITY = 2;

/**
 * Doom's jump: `Player.JumpZ 8` map units per tic, `JumpZ * 35 / TICRATE` in GZDoom's own
 * terms, which is a 32-unit apex. The capsule used to be thrown at 5 world units a second,
 * 320 map units, which went noticeably higher than Doom's jump ever can.
 */
const DOOM_JUMP_SPEED = 8 * 35 / PHYSICS_SCALE;
export const pairKey = (a, b) => JSON.stringify([a, b].sort());
// Heights identify a sector's collision geometry, so a change is easy to spot. A solid
// 3D floor is part of that geometry: the sector's own planes can be still while a waggle
// moves the floor above them, and the movable set must pick the sector up anyway or the
// static trimesh keeps the old floor and everything standing on it falls through.
const sectorHeights = sector => {
  const floors = (sector.threeDFloors || []).filter(floor => floor.solid)
    .map(floor => `${floor.bottom}/${floor.top}`).join(',');
  return `${sector.floorHeight}/${sector.ceilingHeight}[${floors}]`;
};

// This portable snapshot deliberately contains no Rapier handles or WASM memory.
export function validatePhysicsState(snapshot, expectedIds) {
  const fail = message => { throw new Error(`Invalid physics save: ${message}`); };
  const object = value => value && Object.getPrototypeOf(value) === Object.prototype;
  const vector = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Number.isFinite(value[key]));
  if (!object(snapshot) || snapshot.version !== 1 || !Array.isArray(snapshot.bodies)) fail('unsupported snapshot');
  if (snapshot.classicPosition != null && !vector(snapshot.classicPosition, ['x', 'y', 'z'])) fail('invalid classic position');
  const ids = new Set();
  for (const body of snapshot.bodies) {
    if (!object(body) || typeof body.id !== 'string' || ids.has(body.id) ||
      !vector(body.translation, ['x', 'y', 'z']) || !vector(body.rotation, ['x', 'y', 'z', 'w']) ||
      !vector(body.linvel, ['x', 'y', 'z']) || !vector(body.angvel, ['x', 'y', 'z']) ||
      typeof body.sleeping !== 'boolean') fail('invalid body');
    // Saves written before the motion parameters travelled simply have no parameters to restore.
    for (const key of ['gravityScale', 'damping'])
      if (body[key] !== undefined && !Number.isFinite(body[key])) fail('invalid body');
    const length = Math.hypot(...Object.values(body.rotation));
    if (Math.abs(length - 1) > .001) fail('invalid body quaternion');
    ids.add(body.id);
  }
  if (expectedIds && (ids.size !== expectedIds.size || [...ids].some(id => !expectedIds.has(id)))) fail('body IDs do not match level');
  for (const field of ['active', 'contacts', 'started', 'ended']) {
    if (!Array.isArray(snapshot[field]) || new Set(snapshot[field]).size !== snapshot[field].length) fail(`invalid ${field}`);
    for (const key of snapshot[field]) {
      let pair;
      try { pair = JSON.parse(key); } catch { fail(`invalid ${field} pair`); }
      if (!Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1] ||
        !pair.every(id => typeof id === 'string' && (id === '$world' || ids.has(id))) ||
        key !== pairKey(...pair)) fail(`invalid ${field} pair`);
    }
  }
  if (!Array.isArray(snapshot.forces)) fail('invalid forces');
  const forceIds = new Set();
  for (const entry of snapshot.forces) {
    if (!Array.isArray(entry) || entry.length !== 2 || !ids.has(entry[0]) || forceIds.has(entry[0]) ||
      !vector(entry[1], ['x', 'y', 'z'])) fail('invalid force');
    forceIds.add(entry[0]);
  }
  if (!Number.isFinite(snapshot.accumulator) || snapshot.accumulator < -1e-9 || snapshot.accumulator > FIXED_STEP * 8 ||
    !Number.isFinite(snapshot.verticalSpeed) || typeof snapshot.grounded !== 'boolean') fail('invalid stepping state');
  if (snapshot.up !== undefined && (!Array.isArray(snapshot.up) || snapshot.up.length !== 3 ||
    !snapshot.up.every(Number.isFinite) || Math.abs(Math.hypot(...snapshot.up) - 1) > .001)) fail('invalid player up axis');
  return snapshot;
}

export function collisionMesh(project, triangulate, { sectors: liveSectors, moving, dynamic = false } = {}) {
  const positions = [], indices = [];
  /** A brush's own axes are the map's: (x, y) on the floor with z up. Rapier wants y up. */
  const upright = ([x, y, z]) => [x, z, y];
  function triangle(a, b, c) {
    const index = positions.length / 3;
    for (const point of [a, b, c]) positions.push(...point.map(value => value / PHYSICS_SCALE));
    indices.push(index, index + 1, index + 2, index + 2, index + 1, index);
  }
  const sectors = liveSectors || sectorGeometry(project), sectorMap = new Map(sectors.map(sector => [sector.id, sector]));
  for (const sector of sectors) {
    if (moving && moving.has(sector.id) !== dynamic) continue;
    // A solid 3D floor collides as the two planes it is made of plus the band around its
    // edge, whether or not the sector it lives in has any height of its own. A swimmable or
    // non-solid one is only a surface: GZDoom lets you pass through it, and so does this.
    for (const floor of (sector.threeDFloors || []).filter(entry => entry.solid)) {
      for (const shape of sectorShapes(sector.rings)) {
        const points = [...shape.outer, ...shape.holes.flat()];
        for (const face of triangulate(shape.outer, shape.holes)) {
          const [a, b, c] = face.map(index => points[index]);
          triangle([a.x, floor.top, a.y], [b.x, floor.top, b.y], [c.x, floor.top, c.y]);
          triangle([a.x, floor.bottom, a.y], [b.x, floor.bottom, b.y], [c.x, floor.bottom, c.y]);
        }
      }
      for (const ring of sector.rings || []) {
        for (let index = 0; index < ring.length; index++) band(ring[index], ring[(index + 1) % ring.length], floor.bottom, floor.top);
      }
    }
    if (sector.ceilingHeight <= sector.floorHeight) continue;
    for (const shape of sectorShapes(sector.rings)) {
      const points = [...shape.outer, ...shape.holes.flat()];
      for (const face of triangulate(shape.outer, shape.holes)) {
        const [a, b, c] = face.map(index => points[index]);
        triangle([a.x, sector.floorHeight, a.y], [b.x, sector.floorHeight, b.y], [c.x, sector.floorHeight, c.y]);
        // A sky ceiling is still a ceiling to anything that moves through it. Skipping it here, so
        // that the sky pass could draw it, meant the collider for an outdoor sector had no roof:
        // an Archvile blast or a scripted launch carried the player straight out of the level, and
        // GZDoom clamps at `ceilingz` whatever the flat is (`p_mobj.cpp`).
        if (sector.ceilingHeight > sector.floorHeight)
          triangle([a.x, sector.ceilingHeight, a.y], [b.x, sector.ceilingHeight, b.y], [c.x, sector.ceilingHeight, c.y]);
      }
    }
  }
  // Stand-in ground for a project with neither sectors nor brushes, so an empty world is not a void.
  if (!sectors.length && !project.map.brushes?.length) {
    triangle([-20000, 0, -20000], [20000, 0, -20000], [20000, 0, 20000]);
    triangle([-20000, 0, -20000], [20000, 0, 20000], [-20000, 0, 20000]);
  }
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  function band(a, b, bottom, top) {
    if (top <= bottom) return;
    triangle([a.x, bottom, a.y], [b.x, bottom, b.y], [b.x, top, b.y]);
    triangle([a.x, bottom, a.y], [b.x, top, b.y], [a.x, top, a.y]);
  }
  // An aperture is a hole in whatever surface the line draws there, so it is subtracted from
  // each band the same way the renderer subtracts it from each wall face. A line with no
  // openings takes the plain two-triangle path, which is what an imported map always has.
  function wall(a, b, bottom, top, openings) {
    if (top <= bottom) return;
    if (!openings?.length) { band(a, b, bottom, top); return; }
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    for (const face of wallFaceTriangles(length, bottom, top, openings)) {
      const [p, q, r] = face.map(point => [
        a.x + (point.u / length) * (b.x - a.x),
        point.z,
        a.y + (point.u / length) * (b.y - a.y),
      ]);
      triangle(p, q, r);
    }
  }
  for (const line of project.map.walls) {
    if (moving && (moving.has(line.right?.sectorId) || moving.has(line.left?.sectorId)) !== dynamic) continue;
    const a = vertices.get(line.a), b = vertices.get(line.b);
    const front = sectorMap.get(line.right?.sectorId), back = sectorMap.get(line.left?.sectorId);
    const openings = line.openings?.length ? line.openings : null;
    if (!front && !back) { if (line.solid) wall(a, b, 0, line.height, openings); continue; }
    if (!front || !back || line.solid) {
      wall(a, b, Math.min(front?.floorHeight ?? Infinity, back?.floorHeight ?? Infinity),
        Math.max(front?.ceilingHeight ?? -Infinity, back?.ceilingHeight ?? -Infinity), openings);
    } else {
      wall(a, b, Math.min(front.floorHeight, back.floorHeight), Math.max(front.floorHeight, back.floorHeight), openings);
      if (!(front.sky && back.sky)) wall(a, b, Math.min(front.ceilingHeight, back.ceilingHeight), Math.max(front.ceilingHeight, back.ceilingHeight), openings);
    }
  }
  // A level built from brushes — an imported Quake map — has no sectors to collide with, and a solid
  // brush's faces *are* its walls and floors. They are static geometry like the sectors', so they go
  // in the static mesh only: the movable one is rebuilt every time a door moves.
  if (!dynamic && project.map.brushes?.length) {
    for (const brush of project.map.brushes) {
      // A brush the mapper marked passable is scenery: nothing walks into it, and it must not be
      // in the collision mesh either, or "walk through it" would only hold for the game's own traces.
      // A water body is the same, and for a second reason: its volume is where the swimmer *is*,
      // so making it solid would stand the swimmer on top of the water instead of in it.
      if (brush.passable || isWaterBrush(brush)) continue;
      for (const polygon of brushPolygons(brush)) {
        // A brush's face is convex and its outline is already ordered, so a fan is its triangulation.
        const triangles = brush.mesh ? brushPolygonTriangles(polygon)
          : Array.from({ length: polygon.length - 2 }, (_, index) => [0, index + 1, index + 2]);
        for (const indexes of triangles) {
          triangle(...indexes.map(index => upright(polygon[index])));
        }
      }
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), sectors };
}

/**
 * The rotation a collider gets, as a quaternion.
 *
 * A collider stands for the artwork's own shape — a model's triangles, or a box sized from a sprite
 * — so it has to turn exactly the way the drawn mesh turns, and the mesh turns by the object's
 * `angle` alone: a declared model facing is a note about the artwork's own forward, not a pose, so
 * it is not subtracted here. (It used to be, back when the renderer subtracted it too; moving one
 * without the other put the collider off the body, which is what this comment is here to prevent.)
 *
 * A tilted object's collider is tilted with it as well: an object rotated about a horizontal axis is
 * a ramp, and `modelTilt` is already how the renderer tilts the thing that is drawn, so the collider
 * and the artwork agree instead of being two guesses at the same shape.
 */
export function colliderRotation(entity) {
  const angle = -(Number(entity?.angle) || 0) * Math.PI / 180;
  if (entity?.modelTilt) return tiltQuaternion(entity.modelTilt, angle);
  return { x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) };
}

// Doom lets a thing into a gap that exactly matches its height (`P_CheckPosition` only
// refuses a gap smaller than the height), so the capsule is a hair under the 56 unit
// player height: the MAP01 exit sign sits in a 56 unit niche in front of the door, and a
// full-height capsule plus the character controller's query offset could not enter it.
const PLAYER_CAPSULE_HEIGHT = 55;

/** Doom's `maxStepHeight`: the highest floor a walking player climbs without jumping. */
const STEP_HEIGHT = 24;

/**
 * Doom's step-up, answered from the map instead of from the collision mesh.
 *
 * A capsule has to shape-cast over a step to climb it, which fails when the landing is
 * narrower than the capsule, when two risers meet in a corner, or when the step leads under a
 * lower ceiling — MAP01's staircase has all three, and the player came to a stop at the foot
 * of a step Doom walks up. The map already knows the answer, so ask it the way `P_TryMove`
 * does: nothing one-sided may be crossed, the floor may rise by at most one step, and the
 * player has to fit under the destination ceiling. Doom also lets a player's box overlap a
 * step, so the move is carried to just past the line the floor was measured beyond.
 *
 * Returns true when the capsule was put onto the step and the movement has to be recomputed.
 */
function stepUpOnto(state, world, body, collider, move, corrected, controller, query) {
  const horizontal = Math.hypot(move.x, move.z);
  // Only a refused move is worth a second look; a step the capsule could take is already taken.
  if (!(horizontal > 1e-6) || Math.hypot(corrected.x, corrected.z) > horizontal * .5) return false;
  if (!state.sectors || !state.walls) return false;
  const position = body.translation();
  const feet = position.y * PHYSICS_SCALE - PLAYER_CAPSULE_HEIGHT / 2;
  const from = { x: position.x * PHYSICS_SCALE, y: position.z * PHYSICS_SCALE };
  const dx = move.x * PHYSICS_SCALE, dy = move.z * PHYSICS_SCALE, length = Math.hypot(dx, dy);
  // Reach past the capsule's own surface: the step the player stands against is what the
  // destination sector begins behind.
  const reach = PLAYER_CYLINDER.radius + 2;
  const probe = { x: from.x + dx / length * reach, y: from.y + dy / length * reach };
  // Every line the walk crosses within the capsule's reach, nearest first. The first one whose
  // far side is a floor the player can stand on is the step, and crossing it is where that
  // floor begins — the player only has to get that far to stand on it.
  const crossings = [];
  for (const wall of state.walls) {
    const crossing = crossesSegment(from, probe, wall);
    if (crossing !== null) crossings.push({ wall, distance: crossing * reach });
  }
  crossings.sort((a, b) => a.distance - b.distance);
  for (const { wall, distance } of crossings) {
    // A one-sided wall is not a step, and nothing behind it can be walked to either.
    if (!wall.left || !wall.right) return false;
    const target = Math.max(horizontal, distance + 1);
    const to = { x: from.x + dx / length * target, y: from.y + dy / length * target };
    const sector = sectorAt(state.sectors, to.x, to.y);
    if (!sector) continue;
    const rise = sector.floorHeight - feet;
    if (!(rise > .5) || rise > STEP_HEIGHT) continue;
    if (sector.ceilingHeight - sector.floorHeight < PLAYER_CAPSULE_HEIGHT) continue;
    const lifted = { x: position.x, y: position.y + rise / PHYSICS_SCALE, z: position.z };
    body.setTranslation(lifted, true);
    world.propagateModifiedBodyPositionsToColliders();
    controller.computeColliderMovement(collider,
      { x: dx / length * target / PHYSICS_SCALE, y: move.y, z: dy / length * target / PHYSICS_SCALE },
      query.flags, query.groups, query.filter);
    if (Math.hypot(controller.computedMovement().x, controller.computedMovement().z) > horizontal * .5) return true;
    // The step leads nowhere the player fits: put the capsule back and look further along.
    body.setTranslation(position, true);
    world.propagateModifiedBodyPositionsToColliders();
  }
  return false;
}

/** Where the segment `a`→`b` crosses a wall's line, as a fraction of the segment, or null. */
function crossesSegment(a, b, wall) {
  const dx = b.x - a.x, dy = b.y - a.y, sx = wall.end.x - wall.start.x, sy = wall.end.y - wall.start.y;
  const cross = dx * sy - dy * sx;
  if (Math.abs(cross) < 1e-9) return null;
  const qx = wall.start.x - a.x, qy = wall.start.y - a.y;
  const t = (qx * sy - qy * sx) / cross, u = (qx * dy - qy * dx) / cross;
  return t > 1e-6 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

function doomSlideMove(state, start, delta, bottom) {
  const position = { ...start };
  let velocity = { ...delta }, collided = false;
  const steps = 1 + Math.floor(Math.max(Math.abs(delta.x), Math.abs(delta.y)) / 15);
  for (let step = 0; step < steps; step++) {
    const slide = doomSlideStep(state, position, { x: velocity.x / steps, y: velocity.y / steps }, bottom);
    position.x += slide.x; position.y += slide.y;
    if (slide.velocity) {
      collided = true;
      velocity = { x: slide.velocity.x * steps, y: slide.velocity.y * steps };
    }
    if (!velocity.x && !velocity.y) break;
  }
  return { x: position.x - start.x, y: position.y - start.y, velocity: collided ? velocity : null };
}

function doomSlideStep(state, start, delta, bottom) {
  const position = { ...start }, velocity = { ...delta };
  let remaining = { ...delta }, collided = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const end = { x: position.x + remaining.x, y: position.y + remaining.y };
    const walls = state.walls.filter(wall => doomWallBlocksBody(state, wall, end.x, end.y, 16, bottom, 56));
    if (!walls.length) { position.x = end.x; position.y = end.y; break; }
    collided = true;
    const leadX = remaining.x > 0 ? 16 : -16, leadY = remaining.y > 0 ? 16 : -16;
    let nearest = 1, hit = null;
    for (const wall of walls) for (const [x, y] of [[leadX, leadY], [-leadX, leadY], [leadX, -leadY]]) {
      const corner = { x: position.x + x, y: position.y + y };
      const fraction = crossesSegment(corner, { x: corner.x + remaining.x, y: corner.y + remaining.y }, wall);
      if (fraction !== null && fraction <= nearest) { nearest = fraction; hit = wall; }
    }
    if (!hit) {
      const blocked = (x, y) => state.walls.some(wall => doomWallBlocksBody(state, wall, x, y, 16, bottom, 56));
      if (!blocked(position.x, end.y)) { position.y = end.y; velocity.x = 0; }
      else if (!blocked(end.x, position.y)) { position.x = end.x; velocity.y = 0; }
      else { velocity.x = 0; velocity.y = 0; }
      break;
    }
    const fraction = Math.max(0, nearest - 1 / 32);
    position.x += remaining.x * fraction; position.y += remaining.y * fraction;
    const dx = hit.end.x - hit.start.x, dy = hit.end.y - hit.start.y, lengthSquared = dx * dx + dy * dy;
    const project = vector => {
      const along = (vector.x * dx + vector.y * dy) / lengthSquared;
      return { x: dx * along, y: dy * along };
    };
    remaining = project({ x: remaining.x * (1 - nearest), y: remaining.y * (1 - nearest) });
    Object.assign(velocity, remaining);
    if (Math.hypot(remaining.x, remaining.y) < 1e-9) break;
  }
  return { x: position.x - start.x, y: position.y - start.y, velocity: collided ? velocity : null };
}

/**
 * The actor an entity stands in for, if that actor is solid enough to block the player.
 *
 * Death states clear `MF_SOLID` with `A_NoBlocking`; dying alone does not clear it.
 */
function solidActor(project, entity) {
  if (entity.type !== 'enemy' && entity.type !== 'decoration') return null;
  if (entity.solid === false) return null;
  const actor = actorOf(project, entity);
  if (!actor || !(actor.radius > 0) || !(actor.height > 0)) return null;
  // `-SOLID` never blocks. A decoration without `+SOLID` does not block either: a missing
  // flag is a passable prop, not a wall, and treating it as solid made every mod decoration
  // one. Enemies are solid by default (`MONSTER` implies `SOLID`), so only an explicit
  // `-SOLID` unblocks them.
  if (actor.flags?.SOLID === false) return null;
  if (entity.type === 'decoration' && actor.flags?.SOLID !== true) return null;
  return actor;
}

/**
 * The state entities that get a Rapier body, decided exactly as `createPhysics` decides it.
 *
 * A save is validated against this set before it is applied, so it has to include the imported
 * actors that are solid without carrying a physics config of their own.
 */
export function physicsEntityIds(project, entities) {
  const ids = new Set();
  for (const entity of entities) {
    // Exactly `addBody`'s decision: `body: 'none'` takes the body away from an object that would
    // otherwise have its own, but a solid imported actor keeps the kinematic body the actor table
    // gives it. Listing the body-less object made its own save unloadable.
    const config = entity.physics?.body === 'none' ? null : entity.physics;
    if (entity.type === 'player' || config || solidActor(project, entity)) ids.add(entity.id);
  }
  return ids;
}

/**
 * The six corners of a wedge, as a convex hull Rapier collides with face by face.
 *
 * These are the corners of the shape a ramp is *drawn* as, which is the point: a rotated box was a
 * slab whose lower edge reached past the bottom of the surf face, under the floor, and still
 * answered the character controller. Local origin is the middle of the base, +Y up.
 */
function wedgeVertices(config) {
  // The corners come from the ramp model, so the hull the player is stopped by and the wedge they
  // see cannot be two different shapes. Rapier works in metres.
  return new Float32Array(wedgeCorners({ width: config.width, height: config.height,
    depth: config.depth, facing: config.wedge?.facing }).flat().map(value => value / PHYSICS_SCALE));
}

export function createPhysics(project, state, R, triangulate) {
  const initialUnbodiedHeights = new Map(state.entities.filter(entity => entity.type !== 'player' &&
    (!entity.physics || entity.physics.body === 'none') && Number.isFinite(entity.z)).map(entity => [entity.id, entity.z]));
  const world = new R.World({ x: 0, y: -GRAVITY_MS2, z: 0 }), events = new R.EventQueue(true);
  // Parsed model geometry, keyed by the asset source: a rebuild reads each mesh once.
  const modelCache = new Map();
  /** Approximation notes, one per model that could not keep its exact trimesh. */
  const collisionNotes = [];
  world.timestep = FIXED_STEP;
  // Sectors whose heights can change end up in the dynamic collider, because a
  // trimesh cannot be edited in place: the static one is rebuilt without them once,
  // and their current geometry is rebuilt as they move. Events, line specials and
  // ACS all move sectors through the same live sector list, so the set is discovered
  // from the heights themselves instead of from one of those three sources.
  const spawnHeights = new Map(state.sectors.map(sector => [sector.id, sectorHeights(sector)]));
  const movableSectors = new Set(), moving = movableSectors;
  const mesh = collisionMesh(project, triangulate, { sectors: state.sectors, moving });
  let worldCollider = createWorldCollider(mesh);
  const colliderIds = new Map(worldCollider ? [[worldCollider.handle, '$world']] : []), bodies = new Map(), colliders = new Map();
  /** The colliders after the first, for a model built from several parts. */
  const additionalColliders = new Map();
  const unbodiedHeights = new WeakMap();
  /** Heights of the imported actors that block the player; see `solidActor`. */
  const actorHeights = new Map();
  // The water bodies of this level, read once with the world: a level's brushes are fixed while
  // it is played, so a query is a walk down a short list rather than a rebuild of geometry.
  const levelWater = waterVolumes(project.map?.brushes);
  const classicPlanes = state.sectors.length > 0 && !project.terrain && !project.map.brushes?.length &&
    !state.sectors.some(sector => sector.threeDFloors?.length) &&
    !state.entities.some(entity => entity.type !== 'player' && entity.physics && entity.physics.body !== 'none');
  // Impulse joints and the fixed bodies a world-side joint pins to.
  const jointHandles = [], pinnedHandles = [];
  let dynamicCollider = null, worldRevision = -1;
  function createWorldCollider(built) {
    if (!built.indices.length) return null;
    return world.createCollider(R.ColliderDesc.trimesh(built.positions, built.indices).setFriction(.7)
      .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS).setActiveCollisionTypes(R.ActiveCollisionTypes.ALL));
  }
  function replaceCollider(current, built) {
    if (current) { colliderIds.delete(current.handle); world.removeCollider(current, true); }
    const next = createWorldCollider(built);
    if (next) colliderIds.set(next.handle, '$world');
    return next;
  }
  function syncWorld() {
    if (worldRevision === state.worldRevision) return;
    worldRevision = state.worldRevision;
    // A sector that left its spawn height joins the movable set. That is the only
    // time the static mesh has to be rebuilt, so a door opening costs one full
    // rebuild and every following frame only re-triangulates the moving sectors.
    let added = false;
    for (const sector of state.sectors) {
      if (movableSectors.has(sector.id) || spawnHeights.get(sector.id) === sectorHeights(sector)) continue;
      movableSectors.add(sector.id); added = true;
    }
    if (!movableSectors.size) return;
    if (added) {
      worldCollider = replaceCollider(worldCollider,
        collisionMesh(project, triangulate, { sectors: state.sectors, moving: movableSectors }));
    }
    dynamicCollider = replaceCollider(dynamicCollider,
      collisionMesh(project, triangulate, { sectors: state.sectors, moving: movableSectors, dynamic: true }));
    return added;
  }
  /**
   * Pushes the forces authored for this tick onto their bodies and lets water lift what floats.
   *
   * Both movement models run it: the Doom one before its substeps and the Half-Life one before
   * each world step, or an `applyForce` rule and a water volume's buoyancy do nothing there.
   */
  function applyBodyForces() {
    for (const [id, body] of bodies) {
      if (!body.isDynamic()) continue;
      body.resetForces(true);
      const force = forces.get(id);
      if (force) body.addForce({ x: force.x, y: force.z, z: force.y }, true);
      floatInWater(body);
    }
    forces.clear();
  }
  const active = new Set(), forces = new Map();
  /**
   * How many collider pairs currently hold each contact.
   *
   * One object can be several colliders now (a model built from convex parts or from chunks of its
   * own surface), and Rapier reports a begin/end per collider pair. Counting them keeps "the player
   * touched the car" from ending when the first of the car's parts lets go and the others still
   * touch, which fired a `collisionEnded` the player never made.
   */
  const contactCounts = new Map();
  function drainContacts() {
    events.drainCollisionEvents((a, b, begin) => {
      const left = colliderIds.get(a), right = colliderIds.get(b);
      if (!left || !right || left === right) return;
      const key = pairKey(left, right);
      const count = (contactCounts.get(key) || 0) + (begin ? 1 : -1);
      if (count > 0) { contactCounts.set(key, count); active.add(key); }
      else { contactCounts.delete(key); active.delete(key); }
    });
  }
  // Colliders taken out of the world while their body lives on (a monster that died). A
  // disabled collider still stops the character controller, so "not blocking" means detached.
  const detachedColliders = new Set();
  let playerContacts = new Set();
  let frictionGrounded = null;
  let contacts = new Set(), started = new Set(), ended = new Set(), accumulator = 0, verticalSpeed = 0, grounded = false;
  let playerTicsStarted = false;
  let classicPosition = null;
  let ledgeFallen = false;
  // Consecutive substeps the player was stopped on, per world axis. Steps are climbed over
  // a substep or two, so a single blocked substep is not a wall; pressing into one keeps the
  // count climbing.
  let blocked = { x: 0, z: 0 };
  /** Normals of the surfaces the player ran into during the last `step`, in map space. */
  const contactNormals = [];
  /** The speed the last `step` moved the player at, or null when it ran no substep. */
  let achievedVelocity = null;
  // The player's own up axis. Rapier capsules always grow along +Y, so walking on
  // a wall means rotating the character and moving along its plane, not the world's.
  let upMap = [...WORLD_UP];
  // Map space is x/y with z up in map units; Rapier is metres with y up.
  const toRapier = v => ({ x: v[0], y: v[2], z: v[1] });
  const toRapierPoint = v => ({ x: v[0] / PHYSICS_SCALE, y: v[2] / PHYSICS_SCALE, z: v[1] / PHYSICS_SCALE });
  const toMap = v => [v.x, v.z, v.y];
  const contactRay = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  // Called for every object that Rapier does not simulate, every frame. Most never move, so
  // the sector is remembered per object instead of re-tested against the level's rings.
  // A solid 3D floor is a floor: an object above one rests on it rather than on the
  // sector's own floor, which on a floating platform can be hundreds of units below.
  function floorAt(entity) {
    const sector = entitySector(mesh.sectors, entity);
    return sector ? floorHeightAt(sector, entity.z) : 0;
  }
  /**
   * What the water does to one object: it pushes up, it carries it along and it slows it down.
   *
   * The push is the weight of the water the object pushes aside, which is why it is scaled by
   * the share of the object that is under the surface and by the volume's buoyancy: a body
   * floats where `buoyancy * share` balances gravity, so a buoyancy of 1.2 leaves a crate riding
   * with a fifth of itself above the water line and a buoyancy of 0.5 sinks it to the bottom.
   * The drag is linear in the velocity, which is what makes an object drift to a stop in water
   * instead of falling through it at the speed a fall in air would reach.
   */
  function floatInWater(body) {
    if (!levelWater.length) return;
    const at = body.translation();
    const centre = [at.x * PHYSICS_SCALE, at.z * PHYSICS_SCALE, at.y * PHYSICS_SCALE];
    const { fraction, settings } = buoyancyFraction(levelWater, centre);
    if (!(fraction > 0) || !settings) return;
    const mass = body.mass() || 1;
    const push = mass * GRAVITY_MS2 * (Number(settings.buoyancy) || 0) * fraction;
    const current = currentAt(settings);
    // A current is drawn in the map's own axes: x east, y north, z up.
    body.addForce({ x: current.x * mass * fraction, y: push + current.z * mass * fraction,
      z: current.y * mass * fraction }, true);
    const velocity = body.linvel();
    const drag = Math.max(0, Number(settings.drag) || 0) * .25 * mass * fraction;
    body.addForce({ x: -velocity.x * drag, y: -velocity.y * drag, z: -velocity.z * drag }, true);
  }
  // Shortest-arc rotation from the capsule's +Y axis to `axis` (Rapier space).
  function capsuleRotation(axis) {
    if (axis.y > .999999) return { x: 0, y: 0, z: 0, w: 1 };
    if (axis.y < -.999999) return { x: 1, y: 0, z: 0, w: 0 };
    const x = axis.z, z = -axis.x, w = 1 + axis.y, length = Math.hypot(x, z, w);
    return { x: x / length, y: 0, z: z / length, w: w / length };
  }
  // How far a capsule whose axis is `axis` reaches from its centre along `direction`
  // (both Rapier space), in map units: the rounded cap plus the cylinder projection.
  function capsuleExtent(axis, direction) {
    return Math.abs(axis.x * direction.x + axis.y * direction.y + axis.z * direction.z) *
      (PLAYER_CYLINDER.halfHeight - PLAYER_CYLINDER.radius) + PLAYER_CYLINDER.radius;
  }
  // `direction` is in map space; the returned distance is the clearance between the
  // capsule surface and the hit, so "touching" means a small number rather than a
  // per-direction threshold.
  function castSurface(origin, direction, distance) {
    const playerCollider = colliders.get(playerId), rayDirection = toRapier(direction);
    contactRay.origin = toRapierPoint(origin);
    contactRay.dir = rayDirection;
    const hit = world.castRayAndGetNormal(contactRay, distance / PHYSICS_SCALE, true,
      R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, playerCollider);
    if (!hit) return null;
    const normal = toMap(hit.normal);
    return { normal, distance: hit.timeOfImpact * PHYSICS_SCALE - capsuleExtent(toRapier(upMap), rayDirection),
      kind: surfaceKind(normal) };
  }
  /**
   * How far the player's capsule can travel along a straight line before it touches something.
   *
   * This is the `trace` that `shared/try-player-move.js` sweeps with, and it is built from **rays**
   * rather than from Rapier's shape cast: the shape cast in this build answered the same question
   * differently from call to call, which is no foundation for a movement solve, while
   * `castRayAndGetNormal` is the call this engine already trusts for bullets and for the ground
   * check.
   *
   * A capsule is the set of spheres whose centres run along its axis, so sweeping a capsule is
   * sweeping a row of spheres. For a sphere the contact is exact and needs no iteration: a ray from
   * the centre travels `t` to the plane, the centre stops when it is `r` short of it, and because
   * the distance to the plane falls linearly along the ray that is `t - r / (n · -dir)`. Both ends
   * and the middle cover a 56-unit body; `footprint` adds the four corners of the hull's base for
   * the traces that ask about ground.
   */
  function sweepPlayer(from, to, options = {}) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const distance = Math.hypot(dx, dy, dz);
    if (!(distance > 1e-9)) return { fraction: 1, normal: null, startSolid: false };
    const dir = [dx / distance, dy / distance, dz / distance];
    const radius = PLAYER_CYLINDER.radius;
    const axisLength = PLAYER_CYLINDER.halfHeight - radius;
    const up = upVector(upMap);
    const playerCollider = colliders.get(playerId), rayDir = toRapier(dir);
    const reach = (distance + radius) / SWEEP_REACH / PHYSICS_SCALE;
    let nearest = distance, normal = null;
    /** One ray, and what it says the capsule's centre can travel before touching something. */
    const cast = (origin, pad) => {
      contactRay.origin = toRapierPoint(origin);
      contactRay.dir = rayDir;
      // Far enough to reach the *plane*, not just the contact. A sphere touches a surface before
      // its centre covers the distance to it, so a ray cast only as far as the move gets to the
      // plane too late — and the faster the player falls, the further short it lands, which is why
      // a player crossing a surf ramp at speed went straight through it. `SWEEP_REACH` casts out
      // to a grazing angle and the checks below throw away anything the capsule cannot reach.
      const hit = world.castRayAndGetNormal(contactRay, reach, true,
        R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, playerCollider);
      if (!hit) return;
      const mapped = toMap(hit.normal);
      const length = Math.hypot(mapped[0], mapped[1], mapped[2]);
      if (!(length > 1e-6)) return;
      const surface = { x: mapped[0] / length, y: mapped[1] / length, z: mapped[2] / length };
      const approach = -(surface.x * dir[0] + surface.y * dir[1] + surface.z * dir[2]);
      // A surface the capsule is moving *along* — not into — is not an obstacle. Without this a
      // resting contact registers as a hit on every trace: the sphere is already a radius away
      // from the plane, so any approach at all computes a stop behind the start, the move is
      // refused, and the player sits on the ramp instead of sliding down it. `ClipVelocity` has
      // already taken the component that pointed into the surface away, so by the next bump the
      // approach is this small and the surface is simply something to slide over.
      if (approach <= 1e-3) return;
      const travelled = hit.timeOfImpact * PHYSICS_SCALE;
      // A surface the capsule can reach within this move: `travelled * approach` is how far the
      // centre still is from the plane, and anything further is something the player runs past.
      if (travelled * approach > radius + distance * approach + .5) return;
      const stop = pad ? travelled : travelled - radius / approach;
      if (stop < nearest) { nearest = stop; normal = surface; }
    };
    // The capsule's own axis: a sphere's contact is exact, needs no iteration, and — unlike a box
    // — a capsule rests *on* a slope instead of cutting into it, which is what a surf ramp needs.
    for (let index = 0; index < 3; index++) {
      const along = (index / 2) * 2 - 1;
      cast([from.x + up[0] * axisLength * along, from.y + up[1] * axisLength * along,
        from.z + up[2] * axisLength * along], false);
    }
    // The sphere's curved side is what meets a pillar or an outside corner; three rays along the
    // axis pass within a radius of it and report nothing, so the player walked straight through
    // props and clipped corners in a Source-movement map. Two samples on the sphere's own surface,
    // across the direction of travel, close that hole — the sample point being on the surface is
    // why they stop at their own impact and not a radius short of it.
    const flatSpeed = Math.hypot(dir[0], dir[1]);
    if (flatSpeed > 1e-6) {
      const side = [dir[1] / flatSpeed, -dir[0] / flatSpeed, 0];
      for (const sign of [1, -1]) {
        cast([from.x + side[0] * radius * sign, from.y + side[1] * radius * sign, from.z], true);
      }
    }
    // Ground is asked about through the **hull** instead: a capsule's own footprint is its centre
    // line, so a player standing beside a 16-unit step would find only the floor under them and
    // never step up. Source traces the player hull for this, and a hull is four corners: casting
    // from them asks "is there ground under my feet", which is the question `CategorizePosition`,
    // `StepMove` and `StayOnGround` are all really asking.
    if (options.footprint && -dir[0] * up[0] - dir[1] * up[1] - dir[2] * up[2] > .2) {
      const across = Math.abs(up[0]) > .9 ? [0, 1, 0] : [1, 0, 0];
      const depthAxis = [up[1] * across[2] - up[2] * across[1], up[2] * across[0] - up[0] * across[2],
        up[0] * across[1] - up[1] * across[0]];
      const depthLength = Math.hypot(depthAxis[0], depthAxis[1], depthAxis[2]) || 1;
      const depth = [depthAxis[0] / depthLength, depthAxis[1] / depthLength, depthAxis[2] / depthLength];
      const feet = [from.x - up[0] * PLAYER_CYLINDER.halfHeight, from.y - up[1] * PLAYER_CYLINDER.halfHeight,
        from.z - up[2] * PLAYER_CYLINDER.halfHeight];
      for (const side of [1, -1]) for (const other of [1, -1]) {
        cast([feet[0] + across[0] * radius * side + depth[0] * radius * other,
          feet[1] + across[1] * radius * side + depth[1] * radius * other,
          feet[2] + across[2] * radius * side + depth[2] * radius * other], true);
      }
    }
    if (!normal) return { fraction: 1, normal: null, startSolid: false };
    // Stop a hair short, as Source's traces do (`DIST_EPSILON`, 1/32 of a unit). Stopping exactly
    // on the surface leaves the next trace starting *in* it, where a ray along the surface is
    // answered as a hit at zero distance and the player is refused every move.
    const clear = nearest - DIST_EPSILON;
    if (clear <= 1e-4) return { fraction: 0, normal, startSolid: false };
    return { fraction: Math.min(1, clear / distance), normal, startSolid: false };
  }

  /**
   * The collider for a mesh, built from the mesh itself.
   *
   * A ramp, a wall cut in Blockbench, anything whose solid shape is its own artwork: the model's
   * triangles are read back, scaled the way the renderer scales them, and wrapped in a convex
   * hull. Rapier resolves contacts face by face, so a surf face hands back its own normal and the
   * slide along it is the slide the player can see. A model that is not convex is approximated by
   * its hull, which is at least honest about being a solid; it is not silently passed through.
   */
  function modelCollider(entity, config, height) {
    // A generated collider may be its own simplified mesh; the object keeps drawing its model.
    const asset = (project.assets || []).find(item => item.id === (config.collisionAsset || entity.modelAsset));
    const triangles = modelAssetTriangles(asset, modelCache);
    const scale = (Number(entity.modelScale) || 32) / PHYSICS_SCALE;
    // One model, several colliders: `modelColliderShapes` explains why a detailed mesh is not a
    // single trimesh (a trimesh the player overlaps costs about 6 microseconds a triangle a move).
    // A model written in map units (`modelScale: 1`) is level geometry — an exported terrain or a
    // ramp — and keeps its exact surface whether or not it was saved with the flag.
    const walkable = config.walkable === true || Number(entity.modelScale) === 1;
    const built = modelColliderShapes(triangles, { scale, walkable,
      mode: config.modelCollision === 'trimesh' ? 'trimesh' : 'convex' });
    const shapes = [];
    for (const shape of built.shapes) {
      const desc = shape.kind === 'trimesh'
        ? R.ColliderDesc.trimesh(shape.points, shape.indices,
          R.TriMeshFlags.MERGE_DUPLICATE_VERTICES | R.TriMeshFlags.FIX_INTERNAL_EDGES)
        : R.ColliderDesc.convexHull(shape.points);
      if (desc) shapes.push(desc);
    }
    if (shapes.length) {
      if (!built.exact) collisionNotes.push(`${entity.name || entity.id}: its ${Math.round((triangles.indices?.length || 0) / 3)}-face `
        + `collision mesh is built as ${shapes.length} convex part${shapes.length === 1 ? '' : 's'}, because one trimesh `
        + 'that the player stands inside costs more than a frame to resolve.');
      return shapes;
    }
    if (config.modelCollision === 'trimesh') throw new Error(`Cannot build triangle mesh collision for "${entity.name || entity.id}": model has no readable triangles`);
    // No readable triangles: fall back to the box the numbers describe rather than to a shape
    // nothing can collide with.
    return R.ColliderDesc.cuboid(config.width / 2 / PHYSICS_SCALE, Math.max(height, 1) / 2 / PHYSICS_SCALE,
      config.depth / 2 / PHYSICS_SCALE);
  }
  /**
   * Builds the body and collider one object needs, if it needs any.
   *
   * It is a function rather than a loop body because objects appear during play too: a
   * `spawnEntity` cue put a crate in the level with no body, and the player walked through it.
   */
  function addBody(entity) {
    if (Number.isFinite(entity.z)) entity.elevation = entity.z - floorAt(entity);
    const player = entity.type === 'player', config = entity.physics?.body === 'none' ? null : entity.physics;
    // An imported actor is solid in Doom: a monster stops the player rather than being walked
    // through. Its size is the actor's own radius and height, and the body is kinematic
    // because the actor runtime moves the monster itself.
    const actor = player || config ? null : solidActor(project, entity);
    if (!player && !config && !actor) return;
    const height = player ? 56 : config ? config.height : actor.height;
    const radius = player ? 12 : config ? config.radius : actor.radius;
    const bodyType = player || actor ? 'kinematic' : config.body;
    const descriptor = bodyType === 'dynamic' ? R.RigidBodyDesc.dynamic() : bodyType === 'fixed' ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.kinematicPositionBased();
    const bottom = entity.z ?? floorAt(entity) + (entity.elevation || 0);
    // A wedge's origin is its base on the floor; every other shape's is its centre.
    // A wedge's origin is its base on the floor and a model's is its own origin, which is where
    // the renderer puts it too; every other shape's origin is its centre.
    const lift = config?.shape === 'wedge' || config?.shape === 'model' ? 0 : height / 2 + (player ? .4 : 0);
    descriptor.setTranslation(entity.x / PHYSICS_SCALE, (bottom + lift) / PHYSICS_SCALE, entity.y / PHYSICS_SCALE);
    descriptor.setRotation(colliderRotation(entity));
    // The player capsule is re-oriented onto the surface it stands on, so its
    // rotation follows the up axis instead of being locked upright.
    if (!player && config?.lockRotation) descriptor.lockRotations();
    if (bodyType === 'dynamic') descriptor.setCcdEnabled(true);
    // An actor body sits on its own floor and is never rotated onto a surface.
    if (actor) descriptor.setRotation({ x: 0, y: 0, z: 0, w: 1 });
    const body = world.createRigidBody(descriptor);
    const shape = player || actor || config.shape === 'capsule'
      ? R.ColliderDesc.capsule(Math.max(0, (player ? PLAYER_CAPSULE_HEIGHT : height) / 2 - radius) / PHYSICS_SCALE, radius / PHYSICS_SCALE)
      : config.shape === 'ball' ? R.ColliderDesc.ball(radius / PHYSICS_SCALE)
        : config.shape === 'cylinder' ? R.ColliderDesc.cylinder(height / 2 / PHYSICS_SCALE, radius / PHYSICS_SCALE)
          : config.shape === 'cone' ? R.ColliderDesc.cone(height / 2 / PHYSICS_SCALE, radius / PHYSICS_SCALE)
            : config.shape === 'wedge' ? (R.ColliderDesc.convexHull(wedgeVertices(config)) || R.ColliderDesc.cuboid(
              config.width / 2 / PHYSICS_SCALE, Math.max(height, 1) / 2 / PHYSICS_SCALE, config.depth / 2 / PHYSICS_SCALE))
              : config.shape === 'model' ? modelCollider(entity, config, height)
              : R.ColliderDesc.cuboid(config.width / 2 / PHYSICS_SCALE, height / 2 / PHYSICS_SCALE, config.depth / 2 / PHYSICS_SCALE);
    // A model can be several colliders; the rest of the engine talks about one per object.
    let collider = null;
    for (const one of Array.isArray(shape) ? shape : [shape]) {
      one.setActiveEvents(R.ActiveEvents.COLLISION_EVENTS).setActiveCollisionTypes(R.ActiveCollisionTypes.ALL);
      if (actor) one.setFriction(.6);
      else if (!player) {
        one.setSensor(config.sensor).setFriction(config.friction).setRestitution(config.restitution);
        if (bodyType === 'dynamic') one.setMass(config.mass);
      }
      const created = world.createCollider(one, body);
      colliderIds.set(created.handle, entity.id);
      if (collider) {
        const extra = additionalColliders.get(entity.id);
        if (extra) extra.push(created); else additionalColliders.set(entity.id, [created]);
      } else collider = created;
    }
    bodies.set(entity.id, body); colliders.set(entity.id, collider);
    if (actor) actorHeights.set(entity.id, height);
    entity.z = bottom;
  }
  for (const entity of state.entities) addBody(entity);
  createJoints();
  const spawn = state.entities.find(entity => entity.type === 'player'), playerId = spawn.id;
  /** How far below the capsule a surface still counts as ground, in map units. */
  const GROUND_SNAP = 4;
  /** The downward speed a grounded player keeps, in metres a second: contact, without jitter. */
  const GGROUND_PRESS = -.5;
  /** True between a jump and the top of its arc, so only a jump ignores the ground. */
  let jumping = false;
  const controller = world.createCharacterController(.005);
  controller.enableAutostep(STEP_HEIGHT / PHYSICS_SCALE, 12 / PHYSICS_SCALE, true);
  controller.enableSnapToGround(GROUND_SNAP / PHYSICS_SCALE);
  controller.setApplyImpulsesToDynamicBodies(true);
  controller.setCharacterMass(80);
  controller.setMaxSlopeClimbAngle(Math.PI / 4);
  controller.setMinSlopeSlideAngle(Math.PI / 4);
  // Populate the broad phase before the first character query.
  world.step(events);
  events.clear();
  /** A Rapier-space anchor converted into a body's local space. */
  function localAnchor(body, anchor) {
    const t = body.translation(), q = body.rotation();
    const dx = anchor.x - t.x, dy = anchor.y - t.y, dz = anchor.z - t.z;
    // Rotate by the conjugate of the body rotation, which is its inverse.
    const x = -q.x, y = -q.y, z = -q.z, w = q.w;
    return {
      x: (1 - 2 * (y * y + z * z)) * dx + 2 * (x * y - z * w) * dy + 2 * (x * z + y * w) * dz,
      y: 2 * (x * y + z * w) * dx + (1 - 2 * (x * x + z * z)) * dy + 2 * (y * z - x * w) * dz,
      z: 2 * (x * z - y * w) * dx + 2 * (y * z + x * w) * dy + (1 - 2 * (x * x + y * y)) * dz,
    };
  }

  /**
   * A joint's limits in the units the solver uses: radians for a hinge (the editor writes
   * degrees) and metres for a slider (the editor writes map units). A joint pinned to the world
   * has the world as its *first* body, so its slider travel runs the other way and the range is
   * mirrored — otherwise an authored 0…64 lift could not move at all.
   */
  function jointLimits(joint, pinnedFirst) {
    if (!joint?.limits) return null;
    let [low, high] = [Number(joint.limits.min) || 0, Number(joint.limits.max) || 0];
    if (low > high) [low, high] = [high, low];
    if (joint.type === 'revolute') return [low * Math.PI / 180, high * Math.PI / 180];
    [low, high] = [low / PHYSICS_SCALE, high / PHYSICS_SCALE];
    return pinnedFirst ? [-high, -low] : [low, high];
  }

  /**
   * Builds the level's joints. A joint with one open side is pinned to the world, which
   * is how a swinging door or a hanging lamp is made, so that side becomes a fixed body
   * standing exactly at the anchor.
   */
  function createJoints() {
    for (const joint of project.map?.joints || []) {
      try {
        const anchor = toRapierPoint([joint.anchor.x, joint.anchor.y, joint.anchor.z || 0]);
        const bodyA = joint.a ? bodies.get(joint.a) : null;
        const bodyB = joint.b ? bodies.get(joint.b) : null;
        if ((joint.a && !bodyA) || (joint.b && !bodyB)) continue;
        if (!bodyA && !bodyB) continue;
        const pinned = !bodyA || !bodyB
          ? world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(anchor.x, anchor.y, anchor.z))
          : null;
        const first = bodyA || pinned, second = bodyB || pinned;
        const firstAnchor = localAnchor(first, anchor), secondAnchor = localAnchor(second, anchor);
        // A missing component is zero, and the axis is a direction: normalise it the way
        // `newJoint` does so a hand-written descriptor and an editor joint behave the same.
        const raw = [joint.axis?.x ?? 0, joint.axis?.y ?? 0, joint.axis?.z ?? 0];
        const magnitude = Math.hypot(...raw) || 1;
        const axis = toRapier(raw.map(value => value / magnitude));
        let data = null;
        if (joint.type === 'fixed') data = R.JointData.fixed(firstAnchor, { x: 0, y: 0, z: 0, w: 1 }, secondAnchor, { x: 0, y: 0, z: 0, w: 1 });
        else if (joint.type === 'revolute') data = R.JointData.revolute(firstAnchor, secondAnchor, axis);
        else if (joint.type === 'prismatic') data = R.JointData.prismatic(firstAnchor, secondAnchor, axis);
        else if (joint.type === 'spherical') data = R.JointData.spherical(firstAnchor, secondAnchor);
        else if (joint.type === 'rope') data = R.JointData.rope((joint.length || 64) / PHYSICS_SCALE, firstAnchor, secondAnchor);
        else if (joint.type === 'spring') {
          data = R.JointData.spring((joint.length || 64) / PHYSICS_SCALE, joint.stiffness ?? 100, joint.damping ?? 10,
            firstAnchor, secondAnchor);
        }
        if (!data) continue;
        // Limits are *not* taken from the descriptor: this Rapier build only carries them for a
        // prismatic joint, and a unit joint measures along the axis from its first anchor to its
        // second — while a one-sided joint is pinned as the second body. They are converted here
        // and set on the handle instead, which is what the solver reads.
        const limits = jointLimits(joint, !bodyA);
        const handle = world.createImpulseJoint(data, first, second, true);
        if (limits && typeof handle.setLimits === 'function') handle.setLimits(limits[0], limits[1]);
        if (joint.motor && typeof handle.configureMotorVelocity === 'function') {
          handle.configureMotorVelocity(joint.motor.target, joint.motor.stiffness ?? 100);
        }
        jointHandles.push(handle);
        if (pinned) pinnedHandles.push(pinned);
      } catch {
        // A joint the engine refuses is skipped instead of taking the whole level down.
      }
    }
  }

  /** Copies one entity's simulated position back onto the project data. */
  function syncEntity(entity) {
    const body = bodies.get(entity.id);
    if (!body) {
      const floor = floorAt(entity);
      // Route, cue and thing-gravity writers own Z; only an unchanged floor-relative object
      // should be carried by a moving sector rather than have its new height overwritten.
      if (Number.isFinite(entity.z) && (entity.z !== unbodiedHeights.get(entity) ||
        state.pathMotions?.has(entity.id) || state.pathTweens?.some(tween => tween.entityId === entity.id) ||
        state.pathCompleted?.includes(entity.id))) entity.elevation = entity.z - floor;
      entity.z = floor + (entity.elevation || 0);
      unbodiedHeights.set(entity, entity.z);
      return;
    }
    const actorHeight = actorHeights.get(entity.id);
    if (actorHeight !== undefined) {
      // An actor is moved by the actor runtime, not by Rapier, so its collider follows the
      // actor. It stops blocking only when its state clears solidity.
      body.setNextKinematicTranslation({ x: entity.x / PHYSICS_SCALE,
        y: (entity.z + actorHeight / 2) / PHYSICS_SCALE, z: entity.y / PHYSICS_SCALE });
      // A solid decoration has no health to lose, so it always blocks. Disabling the collider
      // is not enough: the character controller still shape-casts against a disabled collider,
      // which left every corpse a wall. The collider is taken out of the world instead, and
      // its broad-phase mapping is dropped so a recycled handle cannot be mistaken for it.
      const blocking = Boolean(solidActor(project, entity));
      const collider = colliders.get(entity.id);
      if (collider && !blocking && !detachedColliders.has(entity.id)) {
        // A model can be several colliders; leaving one behind kept it solid.
        for (const handle of [...colliderIds].filter(([, id]) => id === entity.id).map(([handle]) => handle)) {
          colliderIds.delete(handle);
        }
        world.removeCollider(collider, true);
        for (const other of additionalColliders.get(entity.id) || []) world.removeCollider(other, true);
        detachedColliders.add(entity.id);
      }
      return;
    }
    const position = entity.id === playerId && classicPosition ? classicPosition : body.translation(), q = body.rotation();
    const height = entity.type === 'player' ? 56 : entity.physics.height;
    entity.x = position.x * PHYSICS_SCALE; entity.y = position.z * PHYSICS_SCALE;
    // Feet are half a capsule below the centre along the player's own up axis, so
    // a player lying on a wall reports the height their body actually occupies.
    // A wedge and a model stand on their own origin, so their translation is already the
    // bottom: subtracting half their height here reported them ~98 units underground, and the
    // renderer places what it draws at this number, so the mesh sank while its collider did not.
    const baseAtOrigin = entity.physics?.shape === 'wedge' || entity.physics?.shape === 'model';
    entity.z = position.y * PHYSICS_SCALE - (entity.type === 'player'
      ? PLAYER_CYLINDER.halfHeight * upMap[2] : baseAtOrigin ? 0 : height / 2);
    entity.rotation = { x: q.x, y: q.y, z: q.z, w: q.w };
    if (entity.type === 'player') {
      state.player.x = entity.x; state.player.y = entity.y; state.player.z = entity.z;
    }
  }
  function sync() { for (const entity of state.entities) syncEntity(entity); }
  sync();
  /**
   * Rotate the player capsule onto a new up axis and slide it so the point it was
   * resting on stays put: a capsule rotated in place would end 16 units inside the
   * wall it just stepped onto.
   */
  function orientPlayer(up, clearance = 0) {
    const next = upVector(up), body = bodies.get(playerId), collider = colliders.get(playerId);
    if (!body) { upMap = next; return false; }
    const axis = toRapier(next), previous = toRapier(upMap);
    // Reach of the *old* capsule along the *new* axis: a horizontal capsule only
    // reaches its radius towards a wall it is about to stand on. `clearance` is the
    // measured gap to that surface, so the feet land exactly on it.
    const extent = capsuleExtent(previous, axis) + clearance, position = body.translation();
    const shift = (PLAYER_CYLINDER.halfHeight - extent) / PHYSICS_SCALE;
    const target = { x: position.x + axis.x * shift, y: position.y + axis.y * shift, z: position.z + axis.z * shift };
    const quaternion = capsuleRotation(axis);
    classicPosition = null;
    body.setTranslation(target, true); body.setRotation(quaternion, true);
    body.setNextKinematicTranslation(target); body.setNextKinematicRotation(quaternion);
    world.propagateModifiedBodyPositionsToColliders();
    upMap = next; verticalSpeed = 0;
    sync();
    return true;
  }
  // Sample points around the capsule: centre, then 8 units out along both axes. One
  // ray misses ledges and corners, and a wall spike between two rays is inaudible.
  function contactOrigins(centre, basis) {
    const origins = [];
    for (const offset of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]) {
      origins.push([centre[0] + basis.forward[0] * offset[0] + basis.right[0] * offset[1],
        centre[1] + basis.forward[1] * offset[0] + basis.right[1] * offset[1],
        centre[2] + basis.forward[2] * offset[0] + basis.right[2] * offset[1]]);
    }
    return origins;
  }
  /** True while a surface is under the capsule, measured along the player's up axis. */
  function standingOnSurface() {
    const body = bodies.get(playerId);
    if (!body) return false;
    const axis = upVector(upMap), position = body.translation();
    const centre = [position.x * PHYSICS_SCALE, position.z * PHYSICS_SCALE, position.y * PHYSICS_SCALE];
    const basis = playerBasis(axis);
    for (const origin of contactOrigins(centre, basis)) {
      const hit = castSurface(origin, [-axis[0], -axis[1], -axis[2]], PLAYER_CYLINDER.halfHeight + GROUND_SNAP);
      if (hit && hit.distance <= GROUND_SNAP && dotMap(hit.normal, axis) > .7071) return true;
    }
    return false;
  }
  /** Surfaces the capsule is touching or nearly touching, nearest contact first. */
  function probeSurfaces(up = upMap, reach = SURFACE_REACH) {
    const axis = upVector(up), body = bodies.get(playerId);
    if (!body || !colliders.get(playerId)) return [];
    const basis = playerBasis(axis), position = body.translation();
    const centre = [position.x * PHYSICS_SCALE, position.z * PHYSICS_SCALE, position.y * PHYSICS_SCALE];
    const found = [], seen = new Set();
    const record = hit => {
      if (!hit || hit.distance > reach) return;
      const key = `${hit.kind}|${hit.normal.map(value => value.toFixed(3)).join(',')}`;
      if (seen.has(key)) return;
      seen.add(key); found.push(hit);
    };
    // Feet, head and eight sides: a capsule can touch a wall, a floor and a ceiling
    // at once in a corner, and each classified contact drives a different rule.
    for (const origin of contactOrigins(centre, basis))
      record(castSurface(origin, [-axis[0], -axis[1], -axis[2]], PLAYER_CYLINDER.halfHeight + reach));
    record(castSurface(centre, axis, PLAYER_CYLINDER.halfHeight + reach));
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1], [.7071, .7071], [-.7071, .7071], [.7071, -.7071], [-.7071, -.7071]];
    for (const [forward, right] of sides) {
      const direction = [
        basis.forward[0] * forward + basis.right[0] * right,
        basis.forward[1] * forward + basis.right[1] * right,
        basis.forward[2] * forward + basis.right[2] * right,
      ];
      const length = Math.hypot(...direction) || 1;
      record(castSurface(centre, [direction[0] / length, direction[1] / length, direction[2] / length],
        PLAYER_CYLINDER.radius + reach));
    }
    return found.sort((a, b) => a.distance - b.distance);
  }
  /**
   * One `PM_PlayerMove` substep at a fixed length.
   *
   * A trace moves the whole capsule, so its length is how far the *feet* travel: the samples along
   * the axis and the sphere radius already account for the body's height. Nothing is added on for
   * the half-height here — doing that once made a 2-unit ground probe reach 30 units down, and a
   * player who had just jumped was grounded again before rising a foot.
   */
  function moveStep(dt, velocity) {
    const body = bodies.get(playerId);
    if (!body) return null;
    const position = body.translation();
    const centre = { x: position.x * PHYSICS_SCALE, y: position.z * PHYSICS_SCALE, z: position.y * PHYSICS_SCALE };
    const ground = { stepSize: SV_STEPSIZE, velocity };
    const standing = categorizePosition(centre, null, sweepPlayer, ground);
    // Standing means the floor holds the player up: the fall that gravity asked for is answered
    // by the floor, not added to a slide down it. Leaving it in turns a walkable slope into a
    // chute that accelerates the player downhill, which no amount of friction offsets because
    // the downward velocity only becomes downhill speed *after* friction has run.
    const speed = { ...velocity };
    if (standing.grounded && speed.z < 0) speed.z = 0;
    const result = playerMove(centre, speed, dt, sweepPlayer,
      { grounded: standing.grounded, stepSize: SV_STEPSIZE });
    const next = { x: result.position.x / PHYSICS_SCALE, y: result.position.z / PHYSICS_SCALE,
      z: result.position.y / PHYSICS_SCALE };
    body.setTranslation(next, true);
    if (body.isKinematic()) body.setNextKinematicTranslation(next);
    world.propagateModifiedBodyPositionsToColliders();
    grounded = result.stepped || categorizePosition(result.position, null, sweepPlayer,
      { ...ground, velocity: result.velocity }).grounded;
    return { velocity: { ...result.velocity }, grounded, stepped: result.stepped };
  }

  const api = {
    world, bodies,
    syncWorld,
    /** Starts a frame's worth of `collisionStarted`/`collisionEnded`, as `step` does per frame. */
    beginPlayerFrame() { started = new Set(); ended = new Set(); },
    get contacts() { return contacts; }, get started() { return started; }, get ended() { return ended; }, get grounded() { return grounded; },
    get frictionGrounded() { return frictionGrounded; },
    preparePlayerTic() {
      if (playerTicsStarted) return;
      playerTicsStarted = true;
      if (!classicPlanes || upMap[2] < .999 || verticalSpeed !== 0) return;
      const body = bodies.get(playerId), position = body.translation();
      const planes = doomBodyPlanes(state, position.x * PHYSICS_SCALE, position.z * PHYSICS_SCALE, 16);
      const bottom = position.y * PHYSICS_SCALE - 28;
      if (!planes || bottom < planes.floor || bottom - planes.floor > .5) return;
      const groundedPosition = { ...position, y: (planes.floor + 28) / PHYSICS_SCALE };
      body.setTranslation(groundedPosition, true); body.setNextKinematicTranslation(groundedPosition);
      world.propagateModifiedBodyPositionsToColliders();
      grounded = true; syncEntity(state.entities.find(entity => entity.id === playerId));
    },
    get playerVerticalSpeed() { return verticalSpeed * PHYSICS_SCALE; },
    launchPlayer(speed) {
      verticalSpeed = speed / PHYSICS_SCALE;
      grounded = false; jumping = speed > 0; ledgeFallen = speed > 0; frictionGrounded = null;
    },
    /**
     * Consecutive substeps the player was stopped on, per map axis.
     *
     * Anything above one is a step being climbed; a wall keeps counting, which is what the
     * runtime waits for before it drops the player's momentum.
     */
    get blocked() { return { x: blocked.x, y: blocked.z }; },
    /** Map-space normals of what the player touched in the last `step`. */
    get surfaceNormals() { return contactNormals; },
    /**
     * The speed the last `step` actually moved the player at, in map units a second.
     *
     * This is the honest reading of what the collision did: pressed against a wall it is zero,
     * and sliding down a surf ramp it is the speed along the ramp.
     */
    get playerVelocity() { return achievedVelocity ? { ...achievedVelocity } : null; },
    get up() { return [...upMap]; },
    /** One line per model whose collision could not keep its exact trimesh; see `model-collider.js`. */
    collisionNotes: () => [...collisionNotes],
    orientPlayer, probeSurfaces,
    saveState() {
      const vector = value => ({ x: value.x || 0, y: value.y || 0, z: value.z || 0 });
      return {
        version: 1,
        bodies: [...bodies].map(([id, body]) => ({
          id, translation: vector(body.translation()), rotation: { ...vector(body.rotation()), w: body.rotation().w },
          linvel: vector(body.linvel()), angvel: vector(body.angvel()), sleeping: body.isSleeping(),
          // A cue can change how a body falls, so the number it set is part of the motion being
          // saved: without it a body caught in mid-air fell on at the wrong rate after a load.
          gravityScale: body.gravityScale(), damping: body.linearDamping(),
        })),
        active: [...active], contacts: [...contacts], started: [...started], ended: [...ended],
        forces: [...forces].map(([id, force]) => [id, { ...force }]), accumulator, verticalSpeed, grounded,
        up: [...upMap], classicPosition: classicPosition ? { ...classicPosition } : null,
      };
    },
    restoreState(snapshot) {
      validatePhysicsState(snapshot, new Set(bodies.keys()));
      syncWorld();
      for (const saved of snapshot.bodies) {
        const body = bodies.get(saved.id);
        body.setTranslation(saved.translation, false); body.setRotation(saved.rotation, false);
        if (body.isKinematic()) {
          body.setNextKinematicTranslation(saved.translation); body.setNextKinematicRotation(saved.rotation);
          // Rapier ignores velocity setters for position-based kinematics.
          body.setBodyType(R.RigidBodyType.KinematicVelocityBased, false);
          body.setLinvel(saved.linvel, false); body.setAngvel(saved.angvel, false);
          body.setBodyType(R.RigidBodyType.KinematicPositionBased, false);
        } else {
          body.setLinvel(saved.linvel, false); body.setAngvel(saved.angvel, false);
        }
        if (saved.sleeping) body.sleep(); else body.wakeUp();
        if (Number.isFinite(saved.gravityScale)) body.setGravityScale(saved.gravityScale, false);
        if (Number.isFinite(saved.damping)) { body.setLinearDamping(saved.damping); body.setAngularDamping(saved.damping); }
      }
      active.clear(); contactCounts.clear();
      for (const key of snapshot.active) { active.add(key); contactCounts.set(key, 1); }
      contacts = new Set(snapshot.contacts); started = new Set(snapshot.started); ended = new Set(snapshot.ended);
      forces.clear(); for (const [id, force] of snapshot.forces) forces.set(id, { ...force });
      ({ accumulator, verticalSpeed, grounded } = snapshot);
      classicPosition = snapshot.classicPosition ? { ...snapshot.classicPosition } : null;
      playerTicsStarted = true;
      playerContacts = new Set(snapshot.contacts.filter(key => JSON.parse(key).includes(playerId)));
      frictionGrounded = null; achievedVelocity = null;
      jumping = !grounded && verticalSpeed > 0; ledgeFallen = !grounded;
      blocked = { x: 0, z: 0 }; contactNormals.length = 0;
      upMap = upVector(snapshot.up);
      events.clear();
      world.propagateModifiedBodyPositionsToColliders();
      sync();
      for (const entity of state.entities) if (!bodies.has(entity.id) && initialUnbodiedHeights.has(entity.id))
        entity.z = initialUnbodiedHeights.get(entity.id);
    },
    step(dt, movement) {
      if (!movement.tic && !movement.worldOnly) { started = new Set(); ended = new Set(); }
      const step = movement.tic ? 1 / 35 : FIXED_STEP;
      world.timestep = FIXED_STEP;
      // Consecutive substeps each axis was stopped on; see the getter below.
      if (movement.up && dotMap(upVector(movement.up), upMap) < .999999) orientPlayer(movement.up);
      const axis = toRapier(upMap);
      const gravity = Number.isFinite(movement.gravity) ? movement.gravity : DOOM_GRAVITY;
      // Where and when the player started, so the speed the world actually moved them at can be
      // reported. Dividing by the substeps that really ran, rather than by the frame time, is
      // what makes the number exact: a frame that ran one 1/60s substep and claimed 1/35s would
      // otherwise understate the speed by a third.
      const startBody = classicPosition || bodies.get(playerId)?.translation();
      const startSubsteps = accumulator;
      let collisionVelocity = null;
      // Movement arrives in map space; gravity and the move both follow the up axis.
      const velocity = toRapier([movement.x || 0, movement.y || 0, movement.z || 0]);
      if (!movement.tic) accumulator = Math.min(accumulator + dt, FIXED_STEP * 8);
      let remaining = movement.tic ? dt : accumulator;
      // A movement model can supply its own jump impulse (`sv_jumpvelocity`).
      const jumpSpeed = Number.isFinite(movement.jumpSpeed) ? movement.jumpSpeed / PHYSICS_SCALE : DOOM_JUMP_SPEED;
      // In deep water the swimmer moves to a speed of their own choosing instead of falling: the
      // view points the way, a stroke pushes up, and the volume's buoyancy decides what "doing
      // nothing" means. Water over the ankles is not that — it only slows the body down.
      const swim = movement.water && movement.water.level >= 2 ? movement.water : null;
      const swimVertical = swim ? swimTarget({ level: swim.level, settings: swim.settings,
        pitch: swim.pitch || 0, forward: swim.forward || 0, jump: Boolean(movement.jump) }) : null;
      // A jump is the one upward move that ignores the ground; stepping up onto a ledge also
      // raises the player, and that must still count as standing. A swimmer's stroke is the
      // swim model's business, so it does not also impulse the capsule.
      if (movement.jump && grounded && swimVertical === null) { verticalSpeed = jumpSpeed; grounded = false; jumping = true; ledgeFallen = true; }
      while (remaining + 1e-9 >= step) {
        if (!movement.tic) applyBodyForces();
        const body = bodies.get(playerId), collider = colliders.get(playerId);
        if (!movement.worldOnly) {
          const classic = movement.tic && classicPlanes && axis.y > .999 && !swim;
          if (!classic) classicPosition = null;
          // A player who walks off a ledge has no downward speed yet, and GZDoom gives that
          // one tic twice the gravity, which is what makes a Doom step-down feel sharp.
          // A movement model that carries its own gravity passes `movement.gravity`, and 0
          // means "none at all": the vertical motion is then the model's, not this one's.
          const fell = !grounded && verticalSpeed <= 0 && !ledgeFallen;
          if (grounded) ledgeFallen = false; else if (fell) ledgeFallen = true;
          // A grounded player is pressed into the floor only just enough to stay in contact.
          // Half a unit a substep used to do it, but the controller tolerates only its own
          // 0.005 m offset before pushing back out, so the capsule oscillated by 0.4 units every
          // substep — which reads as the whole view jiggling while walking. This is a twentieth of
          // that, well inside the offset, so the press is absorbed instead of answered.
          // Doom moves with the speed it had and applies gravity afterwards (`P_ZMovement`), which
          // is what gives a jump its 8+7+…+1 = 36 units; taking the move from the already-decremented
          // speed cost every jump one unit a tic (28 units) whenever a physics object was in the level.
          let fallSpeed = verticalSpeed;
          if (swimVertical !== null) {
            const waterDrag = Math.min(1, Math.max(.1, Number(swim.settings.drag) || 3) * step);
            // `swimTarget` answers map units per second — its own clamp is `±swimSpeed`/`sinkSpeed`,
            // the units a water preset is written in — while `verticalSpeed` is metres per second
            // here, like every other speed the controller takes. Using the target as metres gave the
            // swimmer 64 times their speed: a 48 u/s climb became 48 m/s (3,072 u/s) and a sludge
            // body sank at 60 m/s, so any pool threw the player out of the water.
            verticalSpeed += (swimVertical / PHYSICS_SCALE - verticalSpeed) * waterDrag;
            fallSpeed = verticalSpeed;
          } else if (!classic) {
            verticalSpeed = grounded ? GGROUND_PRESS
              : Math.max(-50, verticalSpeed - gravity / PHYSICS_SCALE * step * (fell ? LEDGE_GRAVITY : 1));
          }
          const oldBottom = (classicPosition || body.translation()).y * PHYSICS_SCALE - PLAYER_CYLINDER.halfHeight;
          const fall = classic ? 0 : fallSpeed * step;
          // Snap-to-ground keeps a walking player glued to a step-down instead of bouncing off
          // it, but it also swallows a jump: it pulls the character back down over up to
          // GROUND_SNAP units of the move, so a jump whose first substep rises less than that is
          // cancelled the instant it starts. Half-Life's jump is 160 units/s, which is 2.7 units
          // in a substep — under the snap distance — so jumping simply did nothing under the
          // Source movement model. It is only ever what holds a player down, so a rising player
          // does not get it.
          if (verticalSpeed > 0) controller.disableSnapToGround();
          else controller.enableSnapToGround(GROUND_SNAP / PHYSICS_SCALE);
          const move = {
            x: velocity.x / PHYSICS_SCALE * step + axis.x * fall,
            y: velocity.y / PHYSICS_SCALE * step + axis.y * fall,
            z: velocity.z / PHYSICS_SCALE * step + axis.z * fall,
          };
          const query = { flags: R.QueryFilterFlags.EXCLUDE_SENSORS, groups: undefined,
            filter: candidate => candidate.parent()?.handle !== body.handle };
          controller.computeColliderMovement(collider, move, query.flags, query.groups, query.filter);
          // A walking player takes the step the map allows, whatever the capsule could cast over.
          if (grounded && axis.y > .999) stepUpOnto(state, world, body, collider, move, controller.computedMovement(), controller, query);
          const corrected = controller.computedMovement(), position = classicPosition || body.translation();
          let actorStoppedX = false, actorStoppedZ = false;
          if (movement.tic) {
            let flatContacts = true;
            for (let i = 0; i < controller.numComputedCollisions(); i++) {
              const normal = controller.computedCollision(i).normal1;
              if (!normal || Math.abs(normal.y) < .9999) { flatContacts = false; break; }
            }
            if (flatContacts) { corrected.x = move.x; corrected.z = move.z; }
          }
          if (classic) {
            const slide = doomSlideMove(state, { x: position.x * PHYSICS_SCALE, y: position.z * PHYSICS_SCALE },
              { x: move.x * PHYSICS_SCALE, y: move.z * PHYSICS_SCALE }, oldBottom);
            corrected.x = slide.x / PHYSICS_SCALE; corrected.z = slide.y / PHYSICS_SCALE;
            collisionVelocity = slide.velocity;
            const blockedByActor = (dx, dy) => state.entities.some(entity => {
              const actor = solidActor(project, entity);
              if (!actor || entity.solid === false) return false;
              const bottom = entity.z ?? floorAt(entity), height = entity.height ?? actor.height;
              const radius = 16 + (entity.radius ?? actor.radius);
              return bottom < oldBottom + 56 && bottom + height > oldBottom &&
                Math.abs(entity.x - (position.x + dx) * PHYSICS_SCALE) < radius &&
                Math.abs(entity.y - (position.z + dy) * PHYSICS_SCALE) < radius;
            });
            if (blockedByActor(move.x, move.z)) {
              if (!blockedByActor(0, move.z)) { corrected.x = 0; corrected.z = move.z; actorStoppedX = true; }
              else if (!blockedByActor(move.x, 0)) { corrected.x = move.x; corrected.z = 0; actorStoppedZ = true; }
              else { corrected.x = 0; corrected.z = 0; actorStoppedX = true; actorStoppedZ = true; }
            }
            let planes = doomBodyPlanes(state, (position.x + corrected.x) * PHYSICS_SCALE,
              (position.z + corrected.z) * PHYSICS_SCALE, 16);
            if (planes && (planes.floor - oldBottom > 24 || planes.ceiling - planes.floor < 56 ||
              planes.ceiling - oldBottom < 56)) {
              corrected.x = 0; corrected.z = 0;
              planes = doomBodyPlanes(state, position.x * PHYSICS_SCALE, position.z * PHYSICS_SCALE, 16);
            }
            if (planes) {
              frictionGrounded = oldBottom <= planes.floor;
              const priorVelocity = grounded && !jumping ? 0 : verticalSpeed;
              const gravityMultiplier = priorVelocity === 0 && (grounded || fell) ? LEDGE_GRAVITY : 1;
              let bottom = oldBottom + priorVelocity * step * PHYSICS_SCALE;
              bottom = Math.min(bottom, planes.ceiling - 56);
              grounded = bottom <= planes.floor;
              if (grounded) { bottom = planes.floor; if (verticalSpeed < 0) verticalSpeed = 0; }
              else {
                verticalSpeed -= gravity / PHYSICS_SCALE * step * gravityMultiplier;
                if (bottom + 56 >= planes.ceiling && priorVelocity > 0) verticalSpeed = 0;
              }
              corrected.y = (bottom - oldBottom) / PHYSICS_SCALE;
            }
          }
          if (!classic) frictionGrounded = null;
          if (classic) classicPosition = { x: position.x + corrected.x, y: position.y + corrected.y, z: position.z + corrected.z };
          body.setNextKinematicTranslation({ x: position.x + corrected.x, y: position.y + corrected.y, z: position.z + corrected.z });
          if (movement.tic) {
            body.setTranslation({ x: position.x + corrected.x, y: position.y + corrected.y, z: position.z + corrected.z }, true);
            world.propagateModifiedBodyPositionsToColliders();
          }
          // A wall is the controller being asked to move and given (almost) nothing, while the
          // vertical part of the move shows it is not climbing a step instead. This is measured
          // here rather than from the frame's positions because the controller only runs a
          // substep when its accumulator fills: at 100 frames a second most frames move the
          // capsule nowhere, and reading that as a wall reset the player's momentum ten times
          // in three seconds, so it never reached walking speed.
          const requested = { x: move.x, z: move.z };
          const climbed = Math.abs(corrected.x * axis.x + corrected.y * axis.y + corrected.z * axis.z) > STEP_TOLERANCE;
          const stoppedX = !climbed && Math.abs(requested.x) > BLOCK_TOLERANCE && Math.abs(corrected.x) < Math.abs(requested.x) * BLOCK_FRACTION;
          const stoppedZ = !climbed && Math.abs(requested.z) > BLOCK_TOLERANCE && Math.abs(corrected.z) < Math.abs(requested.z) * BLOCK_FRACTION;
          blocked.x = actorStoppedX ? 3 : stoppedX ? blocked.x + 1 : 0;
          blocked.z = actorStoppedZ ? 3 : stoppedZ ? blocked.z + 1 : 0;
          // Rapier's own grounded test follows world +Y, so it only answers for an
          // upright player; on a wall the contact rays decide instead. It also reports a
          // contact the rays cannot find, which left a player hanging in mid-air after a
          // gravity change, so an upright player has to satisfy both.
          if (!classic) grounded = axis.y > .999 ? controller.computedGrounded() && standingOnSurface() : standingOnSurface();
          // A player on the way up from a jump is not on the ground, whatever the contact rays
          // say. The ground test reaches GROUND_SNAP units below the capsule, which is more than a
          // jump rises in its first substep (Half-Life's 160 units/s is 2.7), so without this the
          // rise was read as still standing, gravity was reset, and the jump did nothing. Only a
          // jump: stepping up onto a ledge also raises the player, and that is still standing.
          if (jumping && verticalSpeed > 0) grounded = false;
          else if (verticalSpeed <= 0) jumping = false;
          playerContacts = new Set();
          contactNormals.length = 0;
          for (let i = 0; i < controller.numComputedCollisions(); i++) {
            const collision = controller.computedCollision(i);
            const other = colliderIds.get(collision.collider.handle);
            if (other) playerContacts.add(pairKey(playerId, other));
            // The surface the capsule ran into, in map space. Source's movement slides the
            // velocity along each of these (`ClipVelocity`), which is what turns a fall onto a
            // surf ramp into speed along the ramp instead of a stop.
            const normal = collision.normal1;
            if (normal) {
              const mapped = toMap(normal);
              const length = Math.hypot(mapped[0], mapped[1], mapped[2]);
              if (length > 1e-6) contactNormals.push({ x: mapped[0] / length, y: mapped[1] / length, z: mapped[2] / length });
            }
          }
        }
        if (!movement.tic) world.step(events);
        drainContacts();
        const next = new Set([...active, ...playerContacts]);
        for (const key of next) if (!contacts.has(key)) started.add(key);
        for (const key of contacts) if (!next.has(key)) ended.add(key);
        contacts = next;
        remaining -= step;
        if (!movement.tic) accumulator -= step;
      }
      sync();
      if (movement.worldOnly) return;
      achievedVelocity = null;
      if (startBody) {
        const now = classicPosition || bodies.get(playerId).translation();
        // The time actually simulated, not the frame time: the accumulator carries over, so a
        // frame can run two substeps of the fixed step while it only asked for 1/35 of a
        // second. Dividing by the frame time instead measured 1.17 times the real speed.
        const seconds = movement.tic ? dt : Math.max(0, startSubsteps + dt - accumulator);
        // `null` when no substep ran this frame, which is most frames at a high frame rate.
        // Reporting 0 instead made a movement model that adopts this velocity wipe its own
        // speed on every such frame, and the player crawled at a fraction of the run speed.
        if (seconds > 1e-9) achievedVelocity = {
          x: (now.x - startBody.x) * PHYSICS_SCALE / seconds,
          y: (now.z - startBody.z) * PHYSICS_SCALE / seconds,
          z: (now.y - startBody.y) * PHYSICS_SCALE / seconds,
        };
      }
      return collisionVelocity;
    },

    /**
     * Moves the player with Half-Life's own algorithm instead of the character controller.
     *
     * The controller is a good general slide solver but it is not `TryPlayerMove`: it refuses to
     * move along a surface steeper than its own slope limit, it reports the *distance* it managed
     * rather than the velocity, and it owns a vertical axis the movement model cannot see. Surfing
     * needs all three the other way round, so the Source movement model gets this instead.
     *
     * Returns `{ velocity, grounded }` — the velocity that survived the collisions, which is what
     * the model keeps for the next tick.
     */
    movePlayer(dt, movement) {
      const body = bodies.get(playerId), collider = colliders.get(playerId);
      if (!body || !collider || !(dt > 0)) return null;
      world.timestep = FIXED_STEP;
      // **One** `TryPlayerMove` per call, over the whole tic. Source does exactly this, and the
      // count is what matters: every collision clips the velocity, so splitting a tic into two
      // substeps clips twice as often and a ramp hands back a different speed. Splitting on the
      // frame's length instead made the same ramp give 173 units of travel per second at 35
      // frames and 210 at 174, so the move is bound to the tic and nothing else.
      const step = moveStep(dt, { x: movement.x || 0, y: movement.y || 0, z: movement.z || 0 });
      if (!step) return null;
      achievedVelocity = { ...step.velocity };
      // The world itself still runs on its own fixed clock: the player is moved by the model, but
      // everything else in the world has to advance in real time, whichever clock asked for it.
      accumulator = Math.min(accumulator + dt, FIXED_STEP * 8);
      while (accumulator + 1e-9 >= FIXED_STEP) {
        // `applyForce` and a water volume's buoyancy have to reach the solver on this path too:
        // they only ran in `step`, so under Half-Life movement every authored force was ignored.
        applyBodyForces();
        world.step(events);
        // The same contact bookkeeping `step` does, so `collisionStarted` and friends still answer
        // under Half-Life movement: `tryPlayerMove` never asks the world which colliders it met.
        drainContacts();
        accumulator -= FIXED_STEP;
      }
      for (const key of active) if (!contacts.has(key)) started.add(key);
      for (const key of contacts) if (!active.has(key)) ended.add(key);
      contacts = new Set(active);
      sync();
      return { velocity: { ...achievedVelocity }, grounded, stepped: step.stepped };
    },
    teleport(id, x, y, z) {
      const entity = state.entities.find(entity => entity.id === id);
      const body = bodies.get(id);
      if (!entity) return;
      const bottom = z ?? floorAt({ x, y }) + (entity.elevation || 0);
      if (!body) { entity.x = x; entity.y = y; entity.z = bottom; entity.elevation = bottom - floorAt(entity); syncEntity(entity); return; }
      const height = entity.type === 'player' ? 56 : actorHeights.get(id) ?? entity.physics.height;
      const baseAtOrigin = entity.physics?.shape === 'wedge' || entity.physics?.shape === 'model';
      const position = entity.type === 'player'
        ? { x: x / PHYSICS_SCALE, y: (bottom + PLAYER_CYLINDER.halfHeight * upMap[2] + .4) / PHYSICS_SCALE, z: y / PHYSICS_SCALE }
        : { x: x / PHYSICS_SCALE, y: (bottom + (baseAtOrigin ? 0 : height / 2)) / PHYSICS_SCALE, z: y / PHYSICS_SCALE };
      if (id === playerId && classicPosition) {
        position.y = (bottom + PLAYER_CYLINDER.halfHeight) / PHYSICS_SCALE;
        classicPosition = { ...position };
      }
      body.setTranslation(position, true);
      if (body.isKinematic()) body.setNextKinematicTranslation(position);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      world.propagateModifiedBodyPositionsToColliders();
      if (id === playerId) verticalSpeed = 0;
      // Only the object that moved: scripts teleport many things per tic, and re-reading
      // every body for each of them made a level with thousands of objects crawl.
      syncEntity(entity);
    },
    rotate(id, angle) {
      const entity = state.entities.find(entity => entity.id === id), body = bodies.get(id);
      if (!entity || !body || id === playerId) return;
      const turned = colliderRotation({ ...entity, angle });
      body.setRotation(turned, true); world.propagateModifiedBodyPositionsToColliders(); syncEntity(entity);
      if (body.isKinematic()) body.setNextKinematicRotation(turned);
    },
    impulse(id, vector) {
      const body = bodies.get(id);
      if (body?.isDynamic()) body.applyImpulse({ x: vector.x, y: vector.z, z: vector.y }, true);
    },
    velocity(id, vector) {
      const body = bodies.get(id);
      if (body?.isDynamic()) body.setLinvel({ x: vector.x, y: vector.z, z: vector.y }, true);
    },
    getVelocity(id) {
      const body = bodies.get(id);
      if (!body) return null;
      const velocity = body.linvel();
      return { x: velocity.x * PHYSICS_SCALE, y: velocity.z * PHYSICS_SCALE, z: velocity.y * PHYSICS_SCALE };
    },
    /**
     * How wet a body standing at this position is, as Doom's waterlevel.
     *
     * The runtime asks once a frame and hands the answer to `step`, so the swimming model, the
     * script that reads the level and the camera tint all come from one query rather than three
     * that could disagree about where the surface is.
     */
    waterLevel(player) {
      if (!levelWater.length || !player) return null;
      return swimLevel(levelWater, { x: player.x, y: player.y, feet: player.z ?? 0,
        height: PLAYER_CYLINDER.halfHeight * 2 });
    },
    /** The water at a point in map space, or null above the surface. */
    waterAt(point) {
      return levelWater.length ? waterAt(levelWater, point) : null;
    },
    /** Every water body of the level, so a script or a preview can ask about all of them. */
    waterVolumeList() { return levelWater; },
    gravityScale(id, scale) {
      const body = bodies.get(id);
      if (body) body.setGravityScale(scale, true);
    },
    damping(id, value) {
      const body = bodies.get(id);
      if (!body) return;
      body.setLinearDamping(value);
      body.setAngularDamping(value);
    },
    force(id, vector) {
      if (!bodies.get(id)?.isDynamic()) return;
      const previous = forces.get(id) || { x: 0, y: 0, z: 0 };
      forces.set(id, { x: previous.x + vector.x, y: previous.y + vector.y, z: previous.z + vector.z });
    },
    /** Gives an object that appeared during play the body its authored copy would have had. */
    add(id) {
      const entity = state.entities.find(entity => entity.id === id);
      if (!entity || bodies.has(id)) return;
      addBody(entity);
      if (bodies.has(id)) { world.propagateModifiedBodyPositionsToColliders(); syncEntity(entity); }
    },
    remove(id) {
      const body = bodies.get(id), collider = colliders.get(id);
      if (!body) return;
      // Removing the body takes every collider with it, so every handle it had stops naming it.
      for (const handle of [...colliderIds].filter(([, owner]) => owner === id).map(([handle]) => handle)) {
        colliderIds.delete(handle);
      }
      world.removeRigidBody(body); bodies.delete(id); colliders.delete(id); additionalColliders.delete(id);
      detachedColliders.delete(id);
      forces.delete(id);
      for (const key of active) if (JSON.parse(key).includes(id)) { active.delete(key); contactCounts.delete(key); }
      for (const set of [contacts, started, ended]) for (const key of set) if (JSON.parse(key).includes(id)) set.delete(key);
    },
    dispose() { world.removeCharacterController(controller); events.free(); world.free(); },
  };
  return api;
}
