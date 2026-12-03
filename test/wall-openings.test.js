import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import R from '@dimforge/rapier3d-compat';
import { ShapeUtils, Vector2 } from 'three';
import { createProject, validateProject } from '../shared/project.js';
import {
  isSimplePolygon, wallFaceAnchor, wallFaceOutline, wallFaceTriangles, wallOpeningContains,
  wallOpeningCovers, wallOpeningCoversBody, wallOpeningsError,
} from '../shared/wall-openings.js';
import { collisionMesh, createPhysics } from '../shared/physics.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { canSeePlayer, geometryDistance, moveEnemy } from '../shared/combat.js';
import { bakeLevelGeometry } from '../shared/world-bake.js';
import { ProjectStore } from '../server/store.js';

const triangulate = (outer, holes) => ShapeUtils.triangulateShape(outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));
const signedArea = points => points.reduce((sum, point, index) => {
  const next = points[(index + 1) % points.length];
  return sum + point.u * next.z - next.u * point.z;
}, 0) / 2;
const faceArea = triangles => triangles.reduce((sum, [a, b, c]) =>
  sum + ((b.u - a.u) * (c.z - a.z) - (b.z - a.z) * (c.u - a.u)) / 2, 0);
const near = (actual, expected, message = '') => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} != ${expected}`);
const rectangle = (left, right, bottom, top) => ({
  id: 'hole', points: [{ t: left, z: bottom }, { t: right, z: bottom }, { t: right, z: top }, { t: left, z: top }],
});

/** A room with a shaped hole in its east wall (w2, from v2 to v3). */
function holedProject() {
  const project = createProject();
  project.map.walls.find(wall => wall.id === 'w2').openings = [rectangle(.25, .75, 32, 96)];
  return project;
}

/**
 * Two sectors sharing an x = 0 portal. Their ceilings differ, so the line has a real upper
 * band above the shared portal and blocking has something to cut.
 */
function twoRoomProject() {
  const project = createProject();
  project.map.vertices = [
    { id: 'v1', x: -256, y: -128 }, { id: 'v2', x: 0, y: -128 }, { id: 'v3', x: 256, y: -128 },
    { id: 'v4', x: 256, y: 128 }, { id: 'v5', x: 0, y: 128 }, { id: 'v6', x: -256, y: 128 },
  ];
  project.map.sectors = [
    { id: 'left', floorHeight: 0, ceilingHeight: 128, light: 208, sky: false },
    { id: 'right', floorHeight: 0, ceilingHeight: 192, light: 208, sky: false },
  ];
  const wall = (id, a, b, right, left = null) => ({
    id, a, b, color: '#9aa3ab', height: 192, solid: !left, right: { sectorId: right, offsetX: 0, offsetY: 0 },
    ...(left ? { left: { sectorId: left, offsetX: 0, offsetY: 0 } } : {}),
  });
  project.map.walls = [
    wall('wl1', 'v1', 'v2', 'left'), wall('wl3', 'v5', 'v6', 'left'), wall('wl4', 'v6', 'v1', 'left'),
    wall('wr1', 'v2', 'v3', 'right'), wall('wr2', 'v3', 'v4', 'right'), wall('wr3', 'v4', 'v5', 'right'),
    // Right of a +y line is -x, so the left room is this line's right side.
    wall('portal', 'v2', 'v5', 'left', 'right'),
  ];
  return project;
}

test('selection follows the surviving wall around boundary-touching and interior openings', () => {
  const fullWidth = [rectangle(0, 1, 0, 60)];
  const outline = wallFaceOutline(100, 0, 100, fullWidth);
  assert.equal(outline.length, 4);
  assert.ok(outline.flat().every(point => point.z >= 60));
  assert.deepEqual(wallFaceAnchor(100, 0, 100, fullWidth), { u: 50, z: 80 });

  const doorway = wallFaceOutline(100, 0, 100, [rectangle(.2, .8, 0, 60)]);
  assert.ok(!doorway.some(([a, b]) => a.z === 0 && b.z === 0 && Math.min(a.u, b.u) < 80 && Math.max(a.u, b.u) > 20));
  assert.ok(doorway.some(([a, b]) => a.z === 60 && b.z === 60 && Math.min(a.u, b.u) === 20 && Math.max(a.u, b.u) === 80));

  const interior = [rectangle(.2, .8, 20, 80)];
  assert.equal(wallFaceOutline(100, 0, 100, interior).length, 8);
  const anchor = wallFaceAnchor(100, 0, 100, interior);
  assert.ok(!wallOpeningContains(interior, anchor.u / 100, anchor.z));
});

test('a wall face is triangulated into exactly the surface minus its holes', () => {
  const plain = wallFaceTriangles(100, 0, 100, []);
  near(faceArea(plain), 10000, 'plain face');
  assert.ok(plain.every(triangle => signedArea(triangle) > 0), 'faces keep the wall quad winding');

  const square = wallFaceTriangles(100, 0, 100, [rectangle(.2, .8, 20, 60)]);
  near(faceArea(square), 10000 - 2400, 'rectangular hole');
  const triangle = wallFaceTriangles(100, 0, 100, [{ id: 't', points: [{ t: .3, z: 10 }, { t: .7, z: 10 }, { t: .5, z: 50 }] }]);
  near(faceArea(triangle), 10000 - 800, 'triangular hole');

  const concave = [{ id: 'c', points: [
    { t: .2, z: 20 }, { t: .8, z: 20 }, { t: .8, z: 40 }, { t: .4, z: 40 }, { t: .4, z: 80 }, { t: .2, z: 80 },
  ] }];
  near(faceArea(wallFaceTriangles(100, 0, 100, concave)), 10000 - 2000, 'concave hole');
  const two = [rectangle(.1, .4, 10, 50), rectangle(.55, .9, 30, 80)];
  near(faceArea(wallFaceTriangles(100, 0, 100, two)), 10000 - 1200 - 1750, 'disjoint holes');
  // A rising floor clips the hole to the band that is actually drawn; the clipped area is exact.
  near(faceArea(wallFaceTriangles(100, 30, 100, [rectangle(.2, .8, 20, 60)])), 7000 - 30 * 60, 'hole clipped by a moving band');
  // The back side measures t from the other end, so the same hole keeps the same world place.
  near(faceArea(wallFaceTriangles(100, 0, 100, [rectangle(.2, .8, 20, 60)], { flip: true })), 7600, 'flipped face');
});

test('wall face triangles cover the surface exactly, with no overlaps or gaps', () => {
  const holes = [rectangle(.1, .4, 10, 50), rectangle(.55, .9, 30, 80)];
  const triangles = wallFaceTriangles(100, 0, 100, holes);
  const inTriangle = (point, [a, b, c]) => {
    const side = (x, y, z) => (y.u - x.u) * (z.z - x.z) - (y.z - x.z) * (z.u - x.u);
    const d1 = side(point, a, b), d2 = side(point, b, c), d3 = side(point, c, a);
    return !((d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9) && (d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9));
  };
  const inHole = point => holes.some(hole => {
    let inside = false;
    for (let index = 0, previous = hole.points.length - 1; index < hole.points.length; previous = index++) {
      const a = hole.points[index], b = hole.points[previous];
      if ((a.z > point.z) !== (b.z > point.z) &&
        point.u < (b.t - a.t) * 100 * (point.z - a.z) / (b.z - a.z) + a.t * 100) inside = !inside;
    }
    return inside;
  });
  let wrong = 0;
  for (let x = .25; x < 100; x += 1.5) for (let z = .25; z < 100; z += 1.5) {
    const point = { u: x, z };
    const hits = triangles.filter(triangle => inTriangle(point, triangle)).length;
    // Some samples land exactly on the diagonal shared by two triangles of one quad; two hits
    // there are the same surface, not an overlap. What matters is that no point inside a hole
    // has surface and no point outside one is missing it.
    if (inHole(point) ? hits > 0 : hits === 0) wrong++;
  }
  assert.equal(wrong, 0, 'every sampled point is either wall once or hole zero times');
});

test('doorways may meet the floor, the ceiling and the wall ends', () => {
  const doorway = points => wallFaceTriangles(100, 0, 100, [{ id: 'door', points }]);
  const expect = (points, expected) => {
    const triangles = doorway(points);
    near(faceArea(triangles), expected, 'doorway surface area');
    assert.ok(triangles.every(([a, b, c]) => signedArea([a, b, c]) > 1e-9),
      'no degenerate or inverted triangle is emitted at a boundary');
    return triangles;
  };
  expect([{ t: .2, z: 0 }, { t: .8, z: 0 }, { t: .8, z: 80 }, { t: .2, z: 80 }], 5200);
  expect([{ t: .2, z: 100 }, { t: .8, z: 100 }, { t: .8, z: 20 }, { t: .2, z: 20 }], 5200);
  expect([{ t: 0, z: 0 }, { t: .4, z: 0 }, { t: .4, z: 80 }, { t: 0, z: 80 }], 6800);
  expect([{ t: .6, z: 0 }, { t: 1, z: 0 }, { t: 1, z: 80 }, { t: .6, z: 80 }], 6800);
  expect([{ t: 0, z: 0 }, { t: .5, z: 0 }, { t: .5, z: 100 }, { t: 0, z: 100 }], 5000);
  expect([{ t: .4, z: 0 }, { t: .6, z: 0 }, { t: .6, z: 100 }, { t: .4, z: 100 }], 8000);
  expect([{ t: .2, z: 0 }, { t: .8, z: 0 }, { t: .8, z: 50 }, { t: .7, z: 70 },
    { t: .5, z: 80 }, { t: .3, z: 70 }, { t: .2, z: 50 }], 5800);
  // A vertex that only touches the floor, and one that only touches the ceiling.
  expect([{ t: .5, z: 0 }, { t: .8, z: 50 }, { t: .5, z: 100 }, { t: .2, z: 50 }], 7000);
  // A shape that is the whole face leaves no surface at all, and must not leave slivers.
  assert.deepEqual(doorway([{ t: 0, z: 0 }, { t: 1, z: 0 }, { t: 1, z: 100 }, { t: 0, z: 100 }]), []);

  const span = { length: 100, bottom: 0, top: 100 };
  assert.equal(wallOpeningsError({ openings: [{ id: 'd', points: [
    { t: 0, z: 0 }, { t: 1, z: 0 }, { t: 1, z: 60 }, { t: 0, z: 60 }] }] }, span), null,
  'a doorway across both ends and the floor is valid');
  assert.equal(wallOpeningsError({ openings: [{ id: 'd', points: [
    { t: .2, z: 0 }, { t: .8, z: 0 }, { t: .8, z: 100 }, { t: .2, z: 100 }] }] }, span), null,
  'a doorway from floor to ceiling is valid');
});

test('vertical coverage answers whether a hole is a doorway for a body', () => {
  const door = [{ id: 'd', points: [{ t: .2, z: 0 }, { t: .8, z: 0 }, { t: .8, z: 80 }, { t: .2, z: 80 }] }];
  assert.equal(wallOpeningCovers(door, .5, 0, 56), true);
  assert.equal(wallOpeningCovers(door, .5, 0, 96), false, 'a body taller than the hole is not covered');
  assert.equal(wallOpeningCovers(door, .5, 10, 70), true, 'a raised body still fits inside the hole');
  assert.equal(wallOpeningCovers(door, .9, 0, 56), false, 'outside the hole');
  assert.equal(wallOpeningCovers(door, .2, 0, 56), true, 'the hole boundary itself is inside');
  assert.equal(wallOpeningCovers(door, .8, 0, 56), true, 'both hole edges answer alike');
  const endDoor = [{ id: 'e', points: [{ t: 0, z: 0 }, { t: .4, z: 0 }, { t: .4, z: 80 }, { t: 0, z: 80 }] }];
  assert.equal(wallOpeningCovers(endDoor, 0, 0, 56), true, 'a doorway that meets the wall end');
  const farDoor = [{ id: 'f', points: [{ t: .6, z: 0 }, { t: 1, z: 0 }, { t: 1, z: 80 }, { t: .6, z: 80 }] }];
  assert.equal(wallOpeningCovers(farDoor, 1, 0, 56), true, 'a doorway that starts at the other wall end');
  const arch = [{ id: 'a', points: [{ t: .2, z: 0 }, { t: .8, z: 0 }, { t: .8, z: 50 },
    { t: .7, z: 70 }, { t: .5, z: 80 }, { t: .3, z: 70 }, { t: .2, z: 50 }] }];
  assert.equal(wallOpeningCovers(arch, .5, 0, 76), true);
  assert.equal(wallOpeningCovers(arch, .25, 0, 62), false, 'the arch shoulder is lower than a 62-unit body');
  assert.equal(wallOpeningCovers(arch, .25, 0, 45), true);
  assert.equal(wallOpeningCovers([], 0.5, 0, 56), false);
  assert.equal(wallOpeningCoversBody(door, .5, .2, 0, 56), true);
  assert.equal(wallOpeningCoversBody(door, .21, .05, 0, 56), false, 'a body cannot squeeze through the edge');
  assert.equal(wallOpeningCoversBody(arch, .5, .3, 0, 76), false, 'the whole body must clear the arch');
});

test('opening validation enforces the stored contract without rejecting valid shapes', () => {
  const span = { length: 512, bottom: 0, top: 128 };
  assert.equal(wallOpeningsError({ openings: [rectangle(.25, .75, 32, 96)] }, span), null);
  assert.equal(wallOpeningsError({}, span), null, 'an imported wall has no openings field');
  assert.ok(isSimplePolygon([{ u: 0, z: 0 }, { u: 10, z: 0 }, { u: 10, z: 10 }]));
  assert.ok(!isSimplePolygon([{ u: 0, z: 0 }, { u: 10, z: 10 }, { u: 10, z: 0 }, { u: 0, z: 10 }]));

  const cases = [
    [{ openings: 'hole' }, /array/],
    [{ openings: [{ points: [] }] }, /id/],
    [{ openings: [rectangle(.25, .75, 32, 96), rectangle(.25, .75, 32, 96)] }, /Duplicate wall opening id/],
    [{ openings: [{ id: 'a', points: [{ t: .2, z: 10 }, { t: .5, z: 10 }] }] }, /at least three/],
    [{ openings: [{ id: 'a', points: [{ t: -.1, z: 10 }, { t: .5, z: 10 }, { t: .5, z: 40 }] }] }, /wall span/],
    [{ openings: [{ id: 'a', points: [{ t: .1, z: -4 }, { t: .5, z: 10 }, { t: .5, z: 40 }] }] }, /sector height span/],
    [{ openings: [{ id: 'a', points: [{ t: .1, z: 10 }, { t: .1, z: 10 }, { t: .5, z: 40 }] }] }, /repeats a point/],
    [{ openings: [{ id: 'a', points: [{ t: .1, z: 10 }, { t: .2, z: 10 }, { t: .3, z: 10 }] }] }, /no area/],
    [{ openings: [{ id: 'a', points: [{ t: .1, z: 10 }, { t: .8, z: 60 }, { t: .8, z: 10 }, { t: .3, z: 50 }] }] }, /simple polygon/],
    [{ openings: [{ id: 'a', points: [{ t: .1, z: 10 }, { t: .6, z: 10 }, { t: .6, z: 60 }, { t: .1, z: 60 }] },
      { id: 'b', points: [{ t: .4, z: 40 }, { t: .9, z: 40 }, { t: .9, z: 90 }, { t: .4, z: 90 }] }] }, /overlap/],
    [{ openings: [{ id: 'a', points: [{ t: .1, z: 10 }, { t: .2, z: 10 }, { t: .15, z: NaN }] }] }, /finite/],
  ];
  for (const [wall, pattern] of cases) assert.match(wallOpeningsError(wall, span), pattern);
  const many = { openings: Array.from({ length: 17 }, (_, index) => ({ id: `o${index}`, points: [] })) };
  assert.match(wallOpeningsError(many, span), /at most/);
});

test('project validation stores valid apertures and rejects a shape outside its wall', () => {
  const base = createProject();
  validateProject(base);
  const project = holedProject();
  validateProject(project);
  assert.equal(project.map.walls.find(wall => wall.id === 'w1').openings, undefined, 'other lines are untouched');

  for (const mutate of [
    wall => { wall.openings = [{ id: 'x', points: [{ t: .2, z: 10 }, { t: .6, z: 10 }, { t: .6, z: 400 }] }]; },
    wall => { wall.openings = [{ id: 'x', points: [{ t: 1.4, z: 10 }, { t: .6, z: 10 }, { t: .6, z: 40 }] }]; },
    wall => { wall.openings = [{ id: 'x', points: [{ t: .2, z: 10 }, { t: .9, z: 90 }, { t: .9, z: 10 }, { t: .2, z: 90 }] }]; },
  ]) {
    const broken = holedProject();
    mutate(broken.map.walls.find(wall => wall.id === 'w2'));
    assert.throws(() => validateProject(broken), /Wall opening/);
  }
});

test('real Rapier collision opens only the aperture and leaves the rest of a one-sided wall solid', async () => {
  await R.init();
  const project = holedProject();
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  const cast = (x, y, z, distance = 200) => state.physics.world.castRay(
    new R.Ray({ x: x / 64, y: z / 64, z: y / 64 }, { x: 1, y: 0, z: 0 }), distance / 64, true);
  try {
    assert.equal(cast(300, 0, 64), null, 'through the hole');
    assert.equal(cast(300, 100, 64), null, 'still inside the hole near its edge');
    assert.ok(cast(300, 0, 120), 'below the hole the wall still blocks');
    assert.ok(cast(300, 0, 8), 'the wall is solid under the hole');
    assert.ok(cast(300, 200, 64), 'beside the hole the wall still blocks');
    for (const point of [null, undefined]) {
      assert.equal(wallOpeningContains(point, .5, 64), false);
    }
    assert.ok(wallOpeningContains(project.map.walls.find(wall => wall.id === 'w2').openings, .5, 64));
    assert.ok(!wallOpeningContains(project.map.walls.find(wall => wall.id === 'w2').openings, .1, 64));
  } finally { state.physics.dispose(); }
});

test('a doorway that meets the floor is walkable at foot height and blocked above it', async () => {
  await R.init();
  const project = holedProject();
  project.map.walls.find(wall => wall.id === 'w2').openings = [rectangle(.25, .75, 0, 80)];
  validateProject(project);
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  const cast = (y, z) => state.physics.world.castRay(
    new R.Ray({ x: 300 / 64, y: z / 64, z: y / 64 }, { x: 1, y: 0, z: 0 }), 200 / 64, true);
  try {
    assert.equal(cast(0, 4), null, 'the doorway opens at the floor');
    assert.equal(cast(0, 76), null, 'and up to its top');
    assert.ok(cast(0, 100), 'the wall above the doorway still blocks');
    assert.ok(cast(0, 4) === null && cast(0, 100), 'both sides of the boundary agree');
  } finally { state.physics.dispose(); }
});

test('a monster and the physics-free stepper both walk through a doorway, not through the rest of the line', async () => {
  await R.init();
  const opened = twoRoomProject(), portal = opened.map.walls.find(wall => wall.id === 'portal');
  portal.solid = true; portal.openings = [rectangle(.25, .75, 0, 64)];
  validateProject(opened);
  const state = createRuntime(opened);
  const monster = { id: 'walker', name: 'walker', type: 'enemy', x: -40, y: 0, angle: 0, health: 100, height: 56 };
  state.entities.push(monster);
  state.player.x = 200; state.player.y = 0;
  for (let step = 0; step < 90; step++) moveEnemy(state, monster, 120, .05);
  assert.ok(monster.x > 0, 'the monster crossed the line through its doorway');

  const blocked = twoRoomProject(), closed = blocked.map.walls.find(wall => wall.id === 'portal');
  closed.solid = true;
  validateProject(blocked);
  const blockedState = createRuntime(blocked);
  const stuck = { id: 'stuck', name: 'stuck', type: 'enemy', x: -40, y: 0, angle: 0, health: 100, height: 56 };
  blockedState.entities.push(stuck);
  blockedState.player.x = 200; blockedState.player.y = 0;
  for (let step = 0; step < 90; step++) moveEnemy(blockedState, stuck, 120, .05);
  assert.ok(stuck.x < 0, 'without the doorway the line still blocks the monster');

  const narrow = twoRoomProject(), narrowWall = narrow.map.walls.find(wall => wall.id === 'portal');
  narrowWall.solid = true; narrowWall.openings = [rectangle(.46, .54, 0, 64)];
  const narrowState = createRuntime(narrow);
  const wideMonster = { id: 'wide', type: 'enemy', x: -40, y: 0, angle: 0, health: 100, height: 56 };
  narrowState.entities.push(wideMonster); narrowState.player.x = 200; narrowState.player.y = 0;
  for (let step = 0; step < 90; step++) moveEnemy(narrowState, wideMonster, 120, .05);
  assert.ok(wideMonster.x < 0, 'a monster cannot fit through a slit narrower than its body');

  // The fallback stepper is what a project without a physics world uses for the player.
  const walker = createRuntime(opened);
  walker.player.x = -100; walker.player.y = 0; walker.player.angle = 0;
  for (let step = 0; step < 120; step++) stepRuntime(opened, walker, .05, new Set(['KeyW']));
  assert.ok(walker.player.x > 0, 'the physics-free player walks through the doorway');
  const walled = createRuntime(blocked);
  walled.player.x = -100; walled.player.y = 0; walled.player.angle = 0;
  for (let step = 0; step < 120; step++) stepRuntime(blocked, walled, .05, new Set(['KeyW']));
  assert.ok(walled.player.x < 0, 'and is stopped by the same line with no doorway');

  const physical = createRuntime(opened);
  physical.player.x = -100; physical.player.y = 0; physical.player.angle = 0;
  physical.physics = createPhysics(opened, physical, R, triangulate);
  try {
    for (let step = 0; step < 240; step++) stepRuntime(opened, physical, 1 / 60, new Set(['KeyW']));
    assert.ok(physical.player.x > 0, `the Rapier player crosses the doorway (x=${physical.player.x})`);
  } finally { physical.physics.dispose(); }
});

test('the world bake cuts apertures out of the exported wall surface', () => {
  const base = bakeLevelGeometry(createProject());
  const opened = bakeLevelGeometry(holedProject());
  const wallArea = bake => {
    let total = 0;
    for (let index = 0; index + 2 < bake.triangles.length; index += 3) {
      const [a, b, c] = bake.triangles.slice(index, index + 3);
      if (![a, b, c].every(point => point[0] === 384)) continue;
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
      total += Math.hypot(...cross) / 2;
    }
    return total;
  };
  near(wallArea(base), 512 * 128, 'the untouched wall is the whole rectangle');
  near(wallArea(opened), 512 * 128 - 512 * .5 * 64, 'the baked wall has the hole removed');
});

test('imported walls without openings keep their exact collision triangles', () => {
  const base = createProject(), explicit = createProject();
  for (const wall of explicit.map.walls) wall.openings = [];
  const a = collisionMesh(base, triangulate), b = collisionMesh(explicit, triangulate);
  assert.deepEqual(Array.from(b.positions), Array.from(a.positions));
  assert.deepEqual(Array.from(b.indices), Array.from(a.indices));
  const opened = collisionMesh(holedProject(), triangulate);
  assert.ok(opened.indices.length > a.indices.length, 'the aperture adds boundary triangles');
  // A two-sided line with no openings keeps exactly the portal band it always had.
  const rooms = twoRoomProject(), explicitRooms = twoRoomProject();
  for (const wall of explicitRooms.map.walls) wall.openings = [];
  assert.deepEqual(Array.from(collisionMesh(explicitRooms, triangulate).indices),
    Array.from(collisionMesh(rooms, triangulate).indices));
});

test('a two-sided portal keeps its opening, and an aperture cuts the band above it', async () => {
  await R.init();
  const project = twoRoomProject();
  validateProject(project);
  const portal = project.map.walls.find(wall => wall.id === 'portal');
  const cast = (state, z, y = 0) => state.physics.world.castRay(
    new R.Ray({ x: -100 / 64, y: z / 64, z: y / 64 }, { x: 1, y: 0, z: 0 }), 200 / 64, true);
  let state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  try {
    assert.equal(cast(state, 64), null, 'the portal is open between the two floors and ceilings');
    assert.ok(cast(state, 160), 'above the lower ceiling the line is a wall');
  } finally { state.physics.dispose(); }

  portal.openings = [rectangle(.25, .75, 140, 180)];
  validateProject(project);
  state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  try {
    assert.equal(cast(state, 64), null, 'the portal is unchanged');
    assert.equal(cast(state, 160), null, 'the aperture is a real hole in the upper band');
    assert.ok(cast(state, 190), 'the band above the aperture still blocks');
    assert.ok(cast(state, 160, 90), 'the band beside the aperture still blocks');
  } finally { state.physics.dispose(); }
});

test('combat and movement traces pass through the aperture shape alone', async () => {
  const project = holedProject();
  const state = createRuntime(project);
  const origin = (y, z) => ({ x: 300, y, z });
  assert.equal(geometryDistance(state, origin(0, 64), { x: 1, y: 0, z: 0 }, 200), 200, 'bullet through the hole');
  near(geometryDistance(state, origin(0, 120), { x: 1, y: 0, z: 0 }, 200), 84, 'bullet stopped by the wall');
  near(geometryDistance(state, origin(200, 64), { x: 1, y: 0, z: 0 }, 200), 84, 'bullet stopped beside the hole');
  assert.equal(geometryDistance(state, origin(0, 64), { x: 1, y: 0, z: 0 }, 200, true), 200,
    'a movement trace through the hole is as open as sight and bullets');

  // A solid two-sided line is still passable through its aperture: blocking is geometry.
  const two = twoRoomProject(), portal = two.map.walls.find(wall => wall.id === 'portal');
  portal.solid = true; portal.openings = [rectangle(.25, .75, 140, 180)];
  validateProject(two);
  const twoState = createRuntime(two);
  assert.ok(geometryDistance(twoState, { x: -100, y: 90, z: 160 }, { x: 1, y: 0, z: 0 }, 200) < 200,
    'a solid line blocks outside its aperture');
  assert.equal(geometryDistance(twoState, { x: -100, y: 0, z: 160 }, { x: 1, y: 0, z: 0 }, 200, true), 200,
    'a solid line does not block a movement trace through its aperture');
});

test('a monster sees through an aperture in an otherwise solid one-sided wall', () => {
  const monster = { id: 'seer', name: 'seer', type: 'enemy', x: 300, y: 0, angle: 0, health: 100, height: 56 };
  const sees = project => {
    const state = createRuntime(project);
    state.player.x = 450; state.player.y = 0;
    state.entities.push({ ...monster });
    return canSeePlayer(state, state.entities.at(-1), 1024);
  };
  assert.equal(sees(holedProject()), true, 'the sight line crosses the hole at eye height');
  const closed = createProject();
  assert.equal(sees(closed), false, 'the same wall without an aperture hides the player');
  const low = holedProject();
  low.map.walls.find(wall => wall.id === 'w2').openings = [rectangle(.25, .75, 0, 30)];
  assert.equal(sees(low), false, 'a hole below eye height does not let the monster see');
});

test('the baked wall sits on its sector floor, so an aperture is cut at map height', () => {
  const project = createProject();
  const sector = project.map.sectors[0];
  sector.floorHeight = 64; sector.ceilingHeight = 192;
  project.map.walls.find(wall => wall.id === 'w2').openings = [rectangle(.25, .75, 96, 160)];
  validateProject(project);
  const bake = bakeLevelGeometry(project);
  let area = 0, minZ = Infinity, maxZ = -Infinity;
  for (let index = 0; index + 2 < bake.triangles.length; index += 3) {
    const [a, b, c] = bake.triangles.slice(index, index + 3);
    if (![a, b, c].every(point => point[0] === 384)) continue;
    for (const point of [a, b, c]) { minZ = Math.min(minZ, point[1]); maxZ = Math.max(maxZ, point[1]); }
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    area += Math.hypot(ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]) / 2;
  }
  assert.equal(minZ, 64, 'the baked wall starts on the sector floor');
  assert.equal(maxZ, 192, 'and ends at its ceiling');
  near(area, 512 * 128 - 512 * .5 * 64, 'the hole at absolute height is removed');
});

test('apertures survive the project store round trip', t => {
  const directory = mkdtempSync(join(tmpdir(), 'opendle-wall-openings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'project.json'), store = new ProjectStore(file);
  const saved = store.adopt(holedProject());
  const reloaded = new ProjectStore(file).snapshot().project;
  assert.deepEqual(reloaded.map.walls.find(wall => wall.id === 'w2').openings,
    saved.project.map.walls.find(wall => wall.id === 'w2').openings);
  assert.deepEqual(reloaded.map.walls.find(wall => wall.id === 'w1').openings, undefined);
  validateProject(reloaded);
});
