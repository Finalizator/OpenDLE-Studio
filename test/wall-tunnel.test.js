import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import R from '@dimforge/rapier3d-compat';
import { ShapeUtils, Vector2 } from 'three';
import { createProject, validateProject } from '../shared/project.js';
import { createWallOpening, cutLevelGeometry, extrudeWallOpening, validateWallOpening } from '../shared/geometry-cut.js';
import { sectorAt, sectorGeometry, sectorShapes } from '../shared/sectors.js';
import { createBoxBrush, faceDistance, facePlane } from '../shared/brushes.js';
import { wallFaceTriangles, wallOpeningCovers } from '../shared/wall-openings.js';
import { createPhysics } from '../shared/physics.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { ProjectStore } from '../server/store.js';

const near = (a, b, message = '') => assert.ok(Math.abs(a - b) < .002, `${message}: ${a} != ${b}`);
// An embedding PNG, so a sidedef may carry a real texture and still validate.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const signedArea = ring => ring.reduce((sum, point, index) => {
  const next = ring[(index + 1) % ring.length];
  return sum + point.x * next.y - next.x * point.y;
}, 0) / 2;
const mapArea = project => sectorGeometry(project).reduce((sum, sector) => sum + sectorShapes(sector.rings)
  .reduce((total, shape) => total + Math.abs(signedArea(shape.outer)) -
    shape.holes.reduce((holes, ring) => holes + Math.abs(signedArea(ring)), 0), 0), 0);
const triangulate = (outer, holes) => ShapeUtils.triangulateShape(outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));

/** room0, then an unmapped gap 200 units wide, then a second room the same size. */
function twoRooms() {
  const project = createProject();
  project.map.vertices.push(
    { id: 'h1', x: -384, y: -656 }, { id: 'h2', x: 384, y: -656 },
    { id: 'h3', x: 384, y: -456 }, { id: 'h4', x: -384, y: -456 },
  );
  project.map.sectors.push({ id: 'hall', floorHeight: 0, ceilingHeight: 128, light: 208, sky: false });
  const side = () => ({ sectorId: 'hall', offsetX: 0, offsetY: 0 });
  project.map.walls.push(
    { id: 'hw1', a: 'h1', b: 'h2', color: '#597b9a', height: 128, solid: true, right: side() },
    { id: 'hw2', a: 'h2', b: 'h3', color: '#597b9a', height: 128, solid: true, right: side() },
    { id: 'hw3', a: 'h3', b: 'h4', color: '#597b9a', height: 128, solid: true, right: side() },
    { id: 'hw4', a: 'h4', b: 'h1', color: '#597b9a', height: 128, solid: true, right: side() },
  );
  return project;
}
const rectangle = (t0, t1, z0, z1) => [{ t: t0, z: z0 }, { t: t1, z: z0 }, { t: t1, z: z1 }, { t: t0, z: z1 }];
const TRIANGLE = [{ t: .25, z: 0 }, { t: .75, z: 0 }, { t: .5, z: 96 }];
// A C: the full rectangle t .2-.8, z 0-96 with a notch from the left between z 32 and 64.
const C_SHAPE = [{ t: .2, z: 0 }, { t: .8, z: 0 }, { t: .8, z: 96 }, { t: .2, z: 96 },
  { t: .2, z: 64 }, { t: .55, z: 64 }, { t: .55, z: 32 }, { t: .2, z: 32 }];

/** The world position of each point of a wall piece's first opening. */
function mouthPoints(project, wall) {
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const a = vertices.get(wall.a), b = vertices.get(wall.b);
  return wall.openings[0].points.map(point => ({ x: a.x + (b.x - a.x) * point.t,
    y: a.y + (b.y - a.y) * point.t, z: point.z }));
}

/** Run `probe` with a real Rapier world, then dispose it. */
async function rays(project, probe) {
  await R.init();
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  try {
    return probe((origin, direction, distance) => state.physics.world.castRay(
      new R.Ray({ x: origin.x / 64, y: origin.z / 64, z: origin.y / 64 },
        { x: direction.x, y: direction.z, z: direction.y }), distance / 64, true));
  } finally { state.physics.dispose(); }
}

function assertTopology(project, expectedArea) {
  validateProject(project);
  const sectors = sectorGeometry(project), vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const keys = new Set();
  near(mapArea(project), expectedArea, 'no overlapping floors or lost map area');
  for (const wall of project.map.walls) {
    const a = vertices.get(wall.a), b = vertices.get(wall.b);
    const wallKey = [JSON.stringify([a.x, a.y]), JSON.stringify([b.x, b.y])].sort().join('/');
    assert.ok(!keys.has(wallKey), 'a boundary has one linedef, not overlapping copies');
    keys.add(wallKey);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 1e-5, 'no collapsed edges');
    for (const vertex of project.map.vertices) {
      if (vertex.id === wall.a || vertex.id === wall.b) continue;
      const t = ((vertex.x - a.x) * (b.x - a.x) + (vertex.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
      if (t <= 1e-6 || t >= 1 - 1e-6) continue;
      assert.ok(Math.hypot(vertex.x - a.x - t * (b.x - a.x), vertex.y - a.y - t * (b.y - a.y)) > 1e-5,
        'no unsplit T junctions');
    }
  }
  for (const sector of sectors) assert.ok(sector.rings.length > 0, 'every sector has a closed boundary');
}

test('validateWallOpening is pure, and createWallOpening stores exact boundary-touching shapes', () => {
  const project = createProject(), snapshot = structuredClone(project);
  const doorway = rectangle(.25, .75, 0, 128);
  const validated = validateWallOpening(project, { wallId: 'w1', points: doorway });
  assert.deepEqual(project, snapshot, 'validating never changes the project');
  assert.equal(validated.wallId, 'w1'); assert.equal(validated.bottom, 0); assert.equal(validated.top, 128);
  assert.deepEqual(validated.points, doorway);

  const created = createWallOpening(project, { wallId: 'w1', points: doorway });
  assert.equal(created.wallId, 'w1');
  assert.match(created.openingId, /^opening_/);
  const stored = project.map.walls.find(wall => wall.id === 'w1').openings;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, created.openingId);
  assert.deepEqual(stored[0].points, doorway, 'the drawn polygon is stored point for point');
  validateProject(project);
  assert.deepEqual(validateWallOpening(project, { wallId: 'w1', points: doorway }).openingId, created.openingId,
    'a stored shape validates as itself');

  // A doorway that touches both wall ends and the whole face is a real Doom doorway, not an error.
  const full = createProject();
  const whole = createWallOpening(full, { wallId: 'w1', points: rectangle(0, 1, 0, 128) });
  assert.equal(whole.wallId, 'w1'); validateProject(full);

  // Arbitrary simple polygons are the stored contract; only extrusion is limited to rectilinear.
  const arched = createProject();
  const arch = [{ t: .3, z: 32 }, { t: .7, z: 32 }, { t: .7, z: 96 }, { t: .5, z: 110 }, { t: .3, z: 96 }];
  assert.equal(createWallOpening(arched, { wallId: 'w1', points: arch }).wallId, 'w1');
  validateProject(arched);
  assert.equal(arched.map.walls.find(wall => wall.id === 'w1').openings[0].points.length, 5);

  // The aperture is triangulated exactly; a boundary-touching hole leaves no degenerate triangle.
  const triangles = wallFaceTriangles(768, 0, 128, stored);
  const triangleArea = triangle => Math.abs(triangle.reduce((sum, point, index) => {
    const next = triangle[(index + 1) % 3];
    return sum + point.u * next.z - next.u * point.z;
  }, 0)) / 2;
  for (const triangle of triangles) {
    assert.ok(triangle.every(point => Number.isFinite(point.u) && Number.isFinite(point.z)), 'finite vertices');
    assert.ok(triangleArea(triangle) > 1e-6, 'no degenerate triangle');
  }
  near(triangles.reduce((sum, triangle) => sum + triangleArea(triangle), 0), 768 * 128 - 384 * 128,
    'the surviving wall surface is the face minus the doorway');
});

test('invalid wall openings are rejected atomically and cannot overlap one another', () => {
  const project = createProject();
  project.map.sectors[0].ceilingHeight = 256;
  project.map.walls.find(wall => wall.id === 'w1').height = 256;
  const snapshot = structuredClone(project);
  const attempts = [
    [{ t: .2, z: 0 }, { t: .6, z: 0 }],
    [{ t: .2, z: 0 }, { t: .6, z: 0 }, { t: .6, z: NaN }],
    [{ t: -.1, z: 0 }, { t: .6, z: 0 }, { t: .6, z: 64 }],
    [{ t: .2, z: -8 }, { t: .6, z: -8 }, { t: .6, z: 64 }],
    [{ t: .2, z: 0 }, { t: .6, z: 300 }, { t: .6, z: 64 }],
    [{ t: .2, z: 0 }, { t: .8, z: 128 }, { t: .2, z: 128 }, { t: .8, z: 0 }],
    [{ t: .2, z: 0 }, { t: .6, z: 0 }, { t: .2, z: 0 }],
  ];
  for (const points of attempts) {
    assert.throws(() => validateWallOpening(project, { wallId: 'w1', points }), /Geometry cut:/);
    assert.throws(() => createWallOpening(project, { wallId: 'w1', points }), /Geometry cut:/);
    assert.deepEqual(project, snapshot, 'a rejected opening leaves the wall untouched');
  }
  assert.throws(() => validateWallOpening(project, { wallId: 'missing', points: rectangle(.2, .6, 0, 64) }),
    /no wall with id missing/);
  createWallOpening(project, { wallId: 'w1', points: rectangle(.2, .4, 0, 64) });
  const saved = structuredClone(project);
  for (const points of [rectangle(.3, .5, 0, 64), rectangle(.2, .4, 0, 64),
    rectangle(.2, .4, 64, 128), rectangle(.1, .5, 32, 96)]) {
    assert.throws(() => createWallOpening(project, { wallId: 'w1', points }), /overlap|already carries/);
    assert.deepEqual(project, saved);
  }
  createWallOpening(project, { wallId: 'w1', points: rectangle(.6, .8, 64, 128) });
  assert.equal(project.map.walls.find(wall => wall.id === 'w1').openings.length, 2);
  validateProject(project);
});

test('extruding a rectangular opening digs an exact tunnel between two rooms', async () => {
  const project = twoRooms();
  createWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96) });
  const result = extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 });
  assert.equal(result.targetSectorId, 'hall'); assert.equal(result.depth, -200); assert.equal(result.strips, 1);
  assert.equal(result.sectorIds.length, 1);
  assertTopology(project, 768 * 512 + 768 * 200 + 384 * 200);
  const geometry = sectorGeometry(project), tunnel = geometry.find(sector => sector.id === result.sectorIds[0]);
  assert.equal(tunnel.floorHeight, 0); assert.equal(tunnel.ceilingHeight, 96);
  assert.equal(sectorAt(geometry, 0, -350).id, tunnel.id, 'the corridor is real walkable space');
  assert.equal(project.map.walls.find(wall => wall.id === 'w1').openings, undefined,
    'the aperture became real geometry, so its record leaves the line');

  // Each end is a two-sided portal whose open band is the aperture, and both side walls are solid.
  const portals = project.map.walls.filter(wall => wall.right && wall.left &&
    [wall.right.sectorId, wall.left.sectorId].includes(tunnel.id));
  assert.equal(portals.length, 2, 'one portal at each end');
  for (const portal of portals) {
    const other = portal.right.sectorId === tunnel.id ? portal.left.sectorId : portal.right.sectorId;
    assert.ok(['room0', 'hall'].includes(other));
  }
  const sides = project.map.walls.filter(wall => wall.solid && wall.right?.sectorId === tunnel.id ||
    wall.solid && wall.left?.sectorId === tunnel.id);
  assert.equal(sides.length, 2, 'solid sides enclose the corridor');

  await R.init();
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  try {
    const cast = (origin, direction, distance) => state.physics.world.castRay(new R.Ray(
      { x: origin.x / 64, y: origin.z / 64, z: origin.y / 64 }, { x: direction.x, y: direction.z, z: direction.y }),
    distance / 64, true);
    assert.equal(cast({ x: 0, y: -350, z: 48 }, { x: 0, y: 1, z: 0 }, 250), null,
      'the corridor opens into the starting room');
    assert.equal(cast({ x: 0, y: -200, z: 48 }, { x: 0, y: -1, z: 0 }, 150), null,
      'the room opens into the corridor');
    assert.equal(cast({ x: 0, y: -350, z: 48 }, { x: 0, y: -1, z: 0 }, 150), null,
      'the corridor opens into the far room');
    const above = cast({ x: 0, y: -200, z: 110 }, { x: 0, y: -1, z: 0 }, 100);
    assert.ok(above); near(above.timeOfImpact * 64, 56, 'the wall above the aperture stays solid');
    const beside = cast({ x: 300, y: -200, z: 48 }, { x: 0, y: -1, z: 0 }, 100);
    assert.ok(beside); near(beside.timeOfImpact * 64, 56, 'the wall beside the aperture stays solid');
  } finally { state.physics.dispose(); }
});

test('rectilinear openings extrude as exact strips with stepped tunnel sectors', () => {
  const project = twoRooms();
  const stepped = [{ t: .25, z: 0 }, { t: .75, z: 0 }, { t: .75, z: 32 }, { t: .5, z: 32 },
    { t: .5, z: 96 }, { t: .25, z: 96 }];
  const result = extrudeWallOpening(project, { wallId: 'w1', points: stepped, depth: -200 });
  assert.equal(result.strips, 2); assert.equal(result.sectorIds.length, 2);
  assertTopology(project, 768 * 512 + 768 * 200 + 384 * 200);
  const geometry = sectorGeometry(project);
  const heights = result.sectorIds.map(id => {
    const sector = geometry.find(item => item.id === id);
    return [sector.floorHeight, sector.ceilingHeight];
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(heights, [[0, 32], [0, 96]], 'each strip keeps its own exact height span');
  // The narrow strip's portal band is 0-32, the tall one 0-96; the step between them is a portal.
  const nearPortals = project.map.walls.filter(wall => wall.right?.sectorId === 'room0' && wall.left &&
    result.sectorIds.includes(wall.left.sectorId));
  assert.equal(nearPortals.length, 2, 'the near wall becomes one portal per strip');
  const step = project.map.walls.filter(wall => wall.right && wall.left &&
    result.sectorIds.includes(wall.right.sectorId) && result.sectorIds.includes(wall.left.sectorId));
  assert.equal(step.length, 1, 'the height change is a real step wall between the strips');
  const tall = geometry.find(sector => sector.ceilingHeight === 96);
  const short = geometry.find(sector => sector.ceilingHeight === 32);
  const tallSide = step[0].right.sectorId === tall.id ? step[0].right : step[0].left;
  assert.equal(tallSide.middle, undefined);
  assert.deepEqual(renderedBands(tallSide, tall, short), [['upper', 32, 96]],
    'the step is drawn on the tall strip\'s side and nowhere else');
});

test('doorways that meet the floor, the ceiling and the wall ends all extrude', () => {
  const shapes = [
    ['full wall', rectangle(0, 1, 0, 128), [0, 128], 768],
    ['start edge', rectangle(0, .5, 0, 96), [0, 96], 384],
    ['end edge', rectangle(.5, 1, 0, 96), [0, 96], 384],
    ['floor to far ceiling', rectangle(.25, .75, 0, 128), [0, 128], 384],
    ['ceiling window', rectangle(.25, .75, 64, 128), [64, 128], 384],
    ['whole width ceiling window', rectangle(0, 1, 64, 128), [64, 128], 768],
  ];
  for (const [label, points, [bottom, top], width] of shapes) {
    const project = twoRooms();
    const result = extrudeWallOpening(project, { wallId: 'w1', points, depth: -200 });
    assert.equal(result.strips, 1, `${label}: one strip`);
    assertTopology(project, 768 * 512 + 768 * 200 + width * 200);
    const geometry = sectorGeometry(project);
    const tunnel = geometry.find(sector => sector.id === result.sectorIds[0]);
    assert.equal(tunnel.floorHeight, bottom, `${label}: exact floor`);
    assert.equal(tunnel.ceilingHeight, top, `${label}: exact ceiling`);
    const centre = { x: (tunnel.bounds.minX + tunnel.bounds.maxX) / 2, y: (tunnel.bounds.minY + tunnel.bounds.maxY) / 2 };
    assert.equal(sectorAt(geometry, centre.x, centre.y).id, tunnel.id, `${label}: walkable space`);
    const nearPortal = project.map.walls.find(wall => wall.right?.sectorId === 'room0' && wall.left?.sectorId === tunnel.id);
    assert.ok(nearPortal, `${label}: the starting wall opens into the corridor`);
  }
});

test('unsupported extrusions are refused explicitly and leave the project untouched', () => {
  const base = () => twoRooms();

  // The requested depth is the tunnel's length: a boundary before it would be cut through.
  let project = base(); const shot = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -260 }),
    /before the requested depth/);
  assert.deepEqual(project, shot);

  project = base();
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: 200 }),
    /near side|already contains a sector/);
  // A line with a sector on both sides has no unmapped space to dig through.
  project = base();
  project.map.vertices.push({ id: 'l1', x: -384, y: -356 }, { id: 'l2', x: 384, y: -356 });
  project.map.sectors.push({ id: 'ledge', floorHeight: 0, ceilingHeight: 128, light: 208, sky: false });
  project.map.walls.find(wall => wall.id === 'w1').left = { sectorId: 'ledge', offsetX: 0, offsetY: 0 };
  const ledge = { sectorId: 'ledge', offsetX: 0, offsetY: 0 };
  project.map.walls.push(
    { id: 'lw1', a: 'l1', b: 'v1', color: '#597b9a', height: 128, solid: true, right: { ...ledge } },
    { id: 'lw2', a: 'v2', b: 'l2', color: '#597b9a', height: 128, solid: true, right: { ...ledge } },
    { id: 'lw3', a: 'l2', b: 'l1', color: '#597b9a', height: 128, solid: true, right: { ...ledge } },
  );
  const twoSided = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /already contains a sector/);
  assert.deepEqual(project, twoSided);

  project = twoRooms();
  project.map.walls.find(wall => wall.id === 'hw3').a = 'h3'; // angled far wall below
  project.map.vertices.find(vertex => vertex.id === 'h4').y = -600;
  project.map.vertices.find(vertex => vertex.id === 'h3').y = -400;
  const before = structuredClone(project);
  // The near, angled boundary lies inside the requested depth, so the tunnel would cut through
  // it; the refusal names why rather than shearing the shape or silently ending short.
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /cut through|parallel|angle/);
  assert.deepEqual(project, before);

  project = twoRooms();
  project.map.sectors.find(sector => sector.id === 'hall').ceilingHeight = 64;
  const low = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /cannot contain the opening/);
  assert.deepEqual(project, low);

  project = twoRooms();
  project.map.sectors.find(sector => sector.id === 'room0').threeDFloors = [{ solid: true, bottom: 32, top: 48 }];
  const platform = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /solid 3D floor/);
  assert.deepEqual(project, platform);

  // A diamond pillar sits entirely in unmapped space, so no wall of it is parallel to the start.
  project = twoRooms();
  const pillarPoints = [['p1', -32, -360], ['p2', 32, -390], ['p3', 96, -360], ['p4', 32, -330]];
  project.map.vertices.push(...pillarPoints.map(([id, x, y]) => ({ id, x, y })));
  project.map.sectors.push({ id: 'pillar', floorHeight: 0, ceilingHeight: 128, light: 208, sky: false });
  const pillarSide = { sectorId: 'pillar', offsetX: 0, offsetY: 0 };
  project.map.walls.push(...pillarPoints.map(([id], index) => ({
    id: `pw${index}`, a: id, b: pillarPoints[(index + 1) % pillarPoints.length][0],
    color: '#597b9a', height: 128, solid: true, right: { ...pillarSide },
  })));
  const blocked = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /pass through sector|cut through/);
  assert.deepEqual(project, blocked);

  // A parallel wall that covers only part of the opening is a blockage, not the far end.
  project = twoRooms();
  project.map.vertices.push({ id: 'q1', x: 0, y: -300 }, { id: 'q2', x: 64, y: -300 },
    { id: 'q3', x: 64, y: -360 }, { id: 'q4', x: 0, y: -360 });
  project.map.sectors.push({ id: 'block', floorHeight: 0, ceilingHeight: 128, light: 208, sky: false });
  const blockSide = { sectorId: 'block', offsetX: 0, offsetY: 0 };
  project.map.walls.push(
    { id: 'qw1', a: 'q1', b: 'q2', color: '#597b9a', height: 128, solid: true, right: { ...blockSide } },
    { id: 'qw2', a: 'q2', b: 'q3', color: '#597b9a', height: 128, solid: true, right: { ...blockSide } },
    { id: 'qw3', a: 'q3', b: 'q4', color: '#597b9a', height: 128, solid: true, right: { ...blockSide } },
    { id: 'qw4', a: 'q4', b: 'q1', color: '#597b9a', height: 128, solid: true, right: { ...blockSide } },
  );
  const partial = structuredClone(project);
  // A parallel wall that covers only part of the opening is a blockage: either it is short of
  // the request (and the refusal names that distance) or it does not span the shape.
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /before the requested depth|does not span its whole width/);
  assert.deepEqual(project, partial);

  project = base();
  createBoxBrush(project, { x: -50, y: -360, z: 0, width: 100, depth: 100, height: 64 });
  const box = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /brush occupies/);
  assert.deepEqual(project, box);

  project = base();
  createWallOpening(project, { wallId: 'w1', points: rectangle(.6, .9, 100, 120) });
  const withHole = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /crosses the tunnel span/);
  assert.deepEqual(project, withHole);
});

/**
 * What the preview draws for one side of a line, from `render.js`'s two-sided rule: the upper
 * band above the back ceiling, the lower band below the back floor, and a middle quad only
 * when a middle texture exists. A one-sided line draws its whole face instead.
 */
function renderedBands(side, front, back) {
  if (!back) return [['full', front.floorHeight, front.ceilingHeight]];
  const bands = [];
  if (!(front.sky && back.sky) && front.ceilingHeight > Math.max(front.floorHeight, back.ceilingHeight))
    bands.push(['upper', Math.max(front.floorHeight, back.ceilingHeight), front.ceilingHeight]);
  if (Math.min(front.ceilingHeight, back.floorHeight) > front.floorHeight)
    bands.push(['lower', front.floorHeight, Math.min(front.ceilingHeight, back.floorHeight)]);
  if (side.middle) bands.push(['middle', Math.max(front.floorHeight, back.floorHeight),
    Math.min(front.ceilingHeight, back.ceilingHeight)]);
  return bands;
}

test('a portal keeps the surrounding wall drawn and never leaves a middle over the hole', () => {
  const project = twoRooms();
  project.assets = [{ id: 'img_stone', name: 'Stone', kind: 'texture', format: 'png', width: 1, height: 1, src: PNG }];
  project.map.walls.find(wall => wall.id === 'w1').right.middle = 'img_stone';
  project.map.walls.find(wall => wall.id === 'hw3').right.middle = 'img_stone';
  const result = extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 });
  validateProject(project);
  const geometry = sectorGeometry(project), byId = new Map(geometry.map(sector => [sector.id, sector]));
  const tunnel = byId.get(result.sectorIds[0]);
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const onLine = y => project.map.walls.filter(wall => {
    const a = vertices.get(wall.a), b = vertices.get(wall.b);
    return Math.abs(a.y - y) < 1e-6 && Math.abs(b.y - y) < 1e-6;
  });
  const nearLine = onLine(-256);
  assert.equal(nearLine.length, 3, 'the starting wall keeps its two outside pieces and gains one portal');
  for (const piece of nearLine) {
    const portal = piece.left?.sectorId === tunnel.id;
    assert.equal(piece.solid, !portal, 'only the aperture piece is a two-sided portal; physics blocks the rest');
    if (portal) {
      assert.equal(piece.right.sectorId, 'room0');
      assert.equal(piece.right.middle, undefined, 'a middle would be drawn across the corridor mouth');
      assert.equal(piece.left.middle, undefined);
      assert.equal(piece.right.lower, 'img_stone'); assert.equal(piece.right.upper, 'img_stone');
      const bands = renderedBands(piece.right, byId.get('room0'), tunnel);
      assert.deepEqual(bands, [['upper', 96, 128]], 'the room sees the wall above the mouth and nothing over it');
      // The corridor's own view of that line: no band inside the tunnel's height span.
      assert.deepEqual(renderedBands(piece.left, tunnel, byId.get('room0')), []);
    } else {
      assert.equal(piece.left, undefined);
      assert.equal(piece.right.middle, 'img_stone', 'the surrounding one-sided face is untouched');
      assert.deepEqual(renderedBands(piece.right, byId.get('room0')), [['full', 0, 128]]);
    }
  }
  const farPortal = onLine(-456).find(piece => piece.left?.sectorId === tunnel.id || piece.right?.sectorId === tunnel.id);
  assert.ok(farPortal); assert.equal(farPortal.solid, false);
  const hallSide = farPortal.right.sectorId === 'hall' ? farPortal.right : farPortal.left;
  const tunnelSide = farPortal.right.sectorId === 'hall' ? farPortal.left : farPortal.right;
  assert.equal(hallSide.middle, undefined, 'the far room keeps its wall above the mouth, not over it');
  assert.deepEqual(renderedBands(hallSide, byId.get('hall'), tunnel), [['upper', 96, 128]]);
  assert.deepEqual(renderedBands(tunnelSide, tunnel, byId.get('hall')), []);

  // The sides of the corridor are ordinary one-sided walls, drawn from its own floor to ceiling.
  const sideWalls = project.map.walls.filter(wall => !wall.right !== !wall.left &&
    (wall.right?.sectorId === tunnel.id || wall.left?.sectorId === tunnel.id) && Math.abs(vertices.get(wall.a).y + 256) < 1e-6);
  assert.equal(sideWalls.length, 2);
  for (const wall of sideWalls) {
    assert.equal(wall.solid, true); assert.equal(wall.right?.middle ?? wall.left?.middle, undefined);
    assert.deepEqual(renderedBands(wall.right || wall.left, tunnel), [['full', 0, 96]]);
  }
});

test('extruding one opening keeps other openings and remaps them onto the split walls', () => {
  const project = twoRooms();
  createWallOpening(project, { wallId: 'w1', points: rectangle(.05, .2, 16, 64) });
  createWallOpening(project, { wallId: 'hw3', points: rectangle(.8, .9, 16, 64) });
  const result = extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .4, 0, 96), depth: -200 });
  validateProject(project);
  assert.equal(result.strips, 1);
  const rounds = values => values.map(value => Math.round(value * 1e6) / 1e6).sort((a, b) => a - b);
  const nearLine = project.map.walls.filter(wall => wall.openings?.length);
  assert.equal(nearLine.length, 2, 'one surviving opening on each split line');
  const nearHole = nearLine.find(wall => wall.right?.sectorId === 'room0');
  assert.deepEqual(rounds(nearHole.openings[0].points.map(point => point.t)), [.2, .2, .8, .8],
    'the hole before the tunnel keeps its place on the shortened piece');
  assert.deepEqual(rounds(nearHole.openings[0].points.map(point => point.z)), [16, 16, 64, 64]);
  const farHole = nearLine.find(wall => wall.right?.sectorId === 'hall');
  assert.deepEqual(rounds(farHole.openings[0].points.map(point => point.t)), [.2, .2, .6, .6]);
  const portalPiece = project.map.walls.find(wall => wall.left?.sectorId === result.sectorIds[0]);
  assert.equal(portalPiece.openings, undefined, 'the extruded shape is gone from the piece it became');
  const geometry = sectorGeometry(project);
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  for (const hole of nearLine) {
    const a = vertices.get(hole.a), b = vertices.get(hole.b);
    for (const point of hole.openings[0].points) {
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const x = a.x + (b.x - a.x) * point.t, y = a.y + (b.y - a.y) * point.t;
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && length > 0);
    }
  }
  assert.ok(geometry.some(sector => sector.id === result.sectorIds[0]));
});

test('a sloped aperture sweeps an exact tube with solid two-sided mouths and real collision', async () => {
  const project = twoRooms();
  // A solid mouth is one face minus the aperture, so its material stays in `middle`; the renderer
  // draws that whole face, not Doom's upper/lower bands.
  project.assets = [{ id: 'img_stone', name: 'Stone', kind: 'texture', format: 'png', width: 1, height: 1, src: PNG }];
  project.map.walls.find(wall => wall.id === 'w1').right.middle = 'img_stone';
  project.map.walls.find(wall => wall.id === 'hw3').right.middle = 'img_stone';
  const result = extrudeWallOpening(project, { wallId: 'w1', points: TRIANGLE, depth: -200 });
  assert.equal(result.mode, 'connected'); assert.equal(result.targetSectorId, 'hall');
  assert.equal(result.strips, 1); assert.ok(result.brushId); assert.equal(result.openingIds.length, 2);
  assertTopology(project, 768 * 512 + 768 * 200 + 386 * 200);
  const brush = project.map.brushes.find(item => item.id === result.brushId);
  assert.equal(brush.mesh.vertices.length, 6); assert.equal(brush.mesh.polygons.length, 3);
  const interior = [0, -356, 48];
  for (const [index, polygon] of brush.mesh.polygons.entries()) {
    const plane = facePlane(brush.faces[index]);
    const fourth = brush.mesh.vertices[polygon[3]];
    near(plane.normal[0] * fourth[0] + plane.normal[1] * fourth[1] + plane.normal[2] * fourth[2] - plane.distance, 0,
      'each swept side is planar');
    assert.ok(faceDistance(brush.faces[index], interior) < -.001, 'each swept side faces out of the tube');
  }
  const mouths = project.map.walls.filter(wall => wall.solid && wall.openings?.length === 1);
  assert.equal(mouths.length, 2);
  const nearMouth = mouths.find(wall => wall.right?.sectorId === 'room0');
  assert.equal(nearMouth.left?.sectorId, result.sectorIds[0], 'the near mouth opens into the bounding sector');
  assert.equal(nearMouth.right.middle, 'img_stone', 'the solid mouth keeps the face material that is drawn minus the hole');
  assert.equal(nearMouth.left.middle, 'img_stone', 'the bounding side carries the same material');
  const expected = TRIANGLE.map(point => ({ x: -384 + 768 * point.t, z: point.z })).sort((a, b) => a.x - b.x);
  const nearWorld = mouthPoints(project, nearMouth).sort((a, b) => a.x - b.x);
  nearWorld.forEach((point, index) => {
    near(point.x, expected[index].x, 'near aperture x');
    assert.equal(point.z, expected[index].z);
  });
  const farMouth = mouths.find(wall => wall !== nearMouth);
  assert.equal((farMouth.right.sectorId === 'hall' ? farMouth.right : farMouth.left).middle, 'img_stone',
    'the far solid mouth keeps its face material too');
  const farWorld = mouthPoints(project, farMouth).sort((a, b) => a.x - b.x);
  farWorld.forEach((point, index) => {
    near(point.x, expected[index].x, 'far aperture x');
    assert.equal(point.z, expected[index].z);
  });
  const rim = brush.mesh.vertices.slice(0, 3).map(([x, , z]) => ({ x, z })).sort((a, b) => a.x - b.x);
  rim.forEach((point, index) => {
    near(point.x, expected[index].x, 'the tube rim matches the near aperture');
    assert.equal(point.z, expected[index].z);
  });

  await rays(project, cast => {
    assert.equal(cast({ x: 0, y: -200, z: 48 }, { x: 0, y: -1, z: 0 }, 150), null, 'the aperture is open');
    assert.equal(cast({ x: -153.6, y: -200, z: 10 }, { x: 0, y: -1, z: 0 }, 150), null, 'the lower slope is open');
    const shoulder = cast({ x: -153.6, y: -200, z: 80 }, { x: 0, y: -1, z: 0 }, 150);
    assert.ok(shoulder); near(shoulder.timeOfImpact * 64, 56, 'the shoulder above the triangle stays solid');
    assert.equal(cast({ x: 0, y: -350, z: 48 }, { x: 0, y: 1, z: 0 }, 250), null, 'the tube opens into the room');
    assert.equal(cast({ x: 0, y: -350, z: 48 }, { x: 0, y: -1, z: 0 }, 150), null, 'the tube opens into the far room');
    const roof = cast({ x: 0, y: -350, z: 80 }, { x: 0, y: 0, z: 1 }, 60);
    assert.ok(roof); near(roof.timeOfImpact * 64, 16, 'the swept ceiling collides from inside the tube');
    const floor = cast({ x: 0, y: -350, z: 80 }, { x: 0, y: 0, z: -1 }, 100);
    assert.ok(floor); near(floor.timeOfImpact * 64, 80, 'the swept floor carries the walker');
  });
  const spawn = project.map.entities.find(entity => entity.type === 'player');
  Object.assign(spawn, { x: 0, y: -200, angle: -90 });
  const state = createRuntime(project);
  state.physics = createPhysics(project, state, R, triangulate);
  try {
    for (let step = 0; step < 240; step++) stepRuntime(project, state, 1 / 60, new Set(['KeyW']));
    assert.ok(state.player.y < -456, `player traverses the shaped tunnel into the far room (${JSON.stringify(state.player)})`);
  } finally { state.physics.dispose(); }
});

test('a vertically multi-span opening sweeps an exact concave tube', async () => {
  const project = twoRooms();
  const result = extrudeWallOpening(project, { wallId: 'w1', points: C_SHAPE, depth: -200 });
  assert.equal(result.mode, 'connected'); assert.ok(result.brushId);
  assertTopology(project, 768 * 512 + 768 * 200 + 462.8 * 200);
  const brush = project.map.brushes.find(item => item.id === result.brushId);
  assert.equal(brush.mesh.polygons.length, 8); assert.equal(brush.mesh.vertices.length, 16);
  const mouth = project.map.walls.find(wall => wall.solid && wall.openings?.length === 1 && wall.right?.sectorId === 'room0');
  assert.equal(mouth.openings[0].points.length, 8);
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const length = Math.hypot(vertices.get(mouth.b).x - vertices.get(mouth.a).x,
    vertices.get(mouth.b).y - vertices.get(mouth.a).y);
  const triangles = wallFaceTriangles(length, -1, 128, mouth.openings);
  assert.ok(triangles.length > 0);
  for (const triangle of triangles) {
    assert.ok(triangle.every(point => Number.isFinite(point.u) && Number.isFinite(point.z)));
    assert.ok(Math.abs(triangle.reduce((sum, point, index) => {
      const next = triangle[(index + 1) % 3];
      return sum + point.u * next.z - next.u * point.z;
    }, 0)) > 1e-6, 'a multi-span hole leaves no degenerate triangle');
  }
  // The notch is a genuine gap: a body through it must fit one arm, not straddle the gap.
  const localT = worldX => {
    const a = vertices.get(mouth.a), b = vertices.get(mouth.b);
    return (worldX - a.x) / (b.x - a.x);
  };
  assert.equal(wallOpeningCovers(mouth.openings, localT(-153.6), 0, 56), false, 'the notch is not a doorway');
  assert.equal(wallOpeningCovers(mouth.openings, localT(-153.6), 0, 24), true, 'the lower arm is');
  assert.equal(wallOpeningCovers(mouth.openings, localT(76.8), 0, 56), true, 'past the notch it is a doorway');

  await rays(project, cast => {
    assert.equal(cast({ x: -153.6, y: -200, z: 16 }, { x: 0, y: -1, z: 0 }, 150), null, 'the lower arm passes');
    assert.equal(cast({ x: -153.6, y: -200, z: 80 }, { x: 0, y: -1, z: 0 }, 150), null, 'the upper arm passes');
    const notch = cast({ x: -153.6, y: -200, z: 48 }, { x: 0, y: -1, z: 0 }, 150);
    assert.ok(notch); near(notch.timeOfImpact * 64, 56, 'the notch stays solid');
    assert.equal(cast({ x: 76.8, y: -200, z: 48 }, { x: 0, y: -1, z: 0 }, 150), null, 'past the notch is open');
    const wall = cast({ x: -153.6, y: -350, z: 48 }, { x: 0, y: 0, z: 1 }, 60);
    assert.ok(wall, 'the notch has a swept ceiling at the lower arm top');
  });
});

test('swept tube faces point out of the corridor for either aperture winding and depth sign', () => {
  const diamond = [{ t: .5, z: 96 }, { t: .75, z: 48 }, { t: .5, z: 0 }, { t: .25, z: 48 }];
  for (const [points, reverseWall] of [diamond, [...diamond].reverse()].flatMap(shape =>
    [[shape, false], [shape, true]])) {
    const project = twoRooms();
    if (reverseWall) {
      const wall = project.map.walls.find(item => item.id === 'w1');
      [wall.a, wall.b] = [wall.b, wall.a];
      [wall.left, wall.right] = [wall.right, wall.left];
    }
    const result = extrudeWallOpening(project, { wallId: 'w1', points, depth: reverseWall ? 200 : -200 });
    validateProject(project);
    const brush = project.map.brushes.find(item => item.id === result.brushId);
    for (const [index] of brush.mesh.polygons.entries())
      assert.ok(faceDistance(brush.faces[index], [0, -356, 48]) < -.001, 'outward for either winding');
    const mouths = project.map.walls.filter(wall => wall.solid && wall.openings?.length === 1);
    assert.equal(mouths.length, 2);
    for (const mouth of mouths)
      assert.ok(mouthPoints(project, mouth).every(point => Number.isFinite(point.x) && Number.isFinite(point.z)));
  }
});

test('a tunnel that ends in unmapped space closes at the requested depth and extends later', async () => {
  const project = twoRooms();
  const result = extrudeWallOpening(project, { wallId: 'w1', points: TRIANGLE, depth: -120 });
  assert.equal(result.mode, 'blind'); assert.equal(result.depth, -120);
  assert.equal(result.capWallIds.length, 1); assert.equal(result.openingIds.length, 1);
  validateProject(project);
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const cap = project.map.walls.find(wall => wall.id === result.capWallIds[0]);
  const a = vertices.get(cap.a), b = vertices.get(cap.b);
  near(a.y, -376, 'the cap is at exactly the requested depth'); near(b.y, -376);
  assert.deepEqual([Math.min(a.x, b.x), Math.max(a.x, b.x)], [-193, 193], 'the cap covers the bounding plan');
  assert.equal(cap.solid, true); assert.ok(cap.right || cap.left);
  const geometry = sectorGeometry(project);
  assert.equal(sectorAt(geometry, 0, -350)?.id, result.sectorIds[0]);
  assert.ok(!sectorAt(geometry, 0, -380), 'nothing lies beyond the cap');
  await rays(project, cast => {
    const stopped = cast({ x: 0, y: -200, z: 48 }, { x: 0, y: -1, z: 0 }, 300);
    assert.ok(stopped); near(stopped.timeOfImpact * 64, 176, 'the blind end is exactly at the requested depth');
    assert.equal(cast({ x: 0, y: -350, z: 48 }, { x: 0, y: 1, z: 0 }, 250), null, 'the cap still opens to the room');
  });
  // The cap is an ordinary one-sided wall, so a selection can extrude onward from it.
  const again = extrudeWallOpening(project, { wallId: cap.id,
    points: [{ t: .3, z: 16 }, { t: .7, z: 16 }, { t: .5, z: 64 }], depth: -80 });
  assert.equal(again.mode, 'connected'); assert.equal(again.targetSectorId, 'hall');
  assert.equal(again.openingIds.length, 2);
  validateProject(project);
  assert.equal(project.map.walls.filter(wall => wall.solid && wall.openings?.length).length, 3,
    'the first mouth, the extension mouth and the far mouth are solid, holed walls');

  const strips = twoRooms();
  const stripResult = extrudeWallOpening(strips, { wallId: 'w1', points: rectangle(.25, .75, 0, 64), depth: -120 });
  assert.equal(stripResult.mode, 'blind'); assert.equal(stripResult.capWallIds.length, 1);
  validateProject(strips);
  const stripVertices = new Map(strips.map.vertices.map(vertex => [vertex.id, vertex]));
  const stripCap = strips.map.walls.find(wall => wall.id === stripResult.capWallIds[0]);
  near(stripVertices.get(stripCap.a).y, -376, 'the all-sector corridor keeps the requested depth too');
});

test('new tunnel sectors keep only static look, never gameplay or mover state', () => {
  for (const points of [rectangle(.25, .75, 0, 96), TRIANGLE]) {
    const project = twoRooms();
    Object.assign(project.map.sectors[0], { light: 96, textureScale: 2, tag: 7, special: 9, damage: 5,
      gravity: .5, door: { initial: 'closed', activation: 'manual', openHeight: 128, closedHeight: 0 },
      moverOrigins: { lower: 0, upper: 128, origin: 128 },
      threeDFloors: [{ type: 1, solid: true, thin: false, bottom: 100, top: 120 }] });
    validateProject(project);
    const result = extrudeWallOpening(project, { wallId: 'w1', points, depth: -200 });
    for (const sectorId of result.sectorIds) {
      const tunnel = project.map.sectors.find(sector => sector.id === sectorId);
      assert.equal(tunnel.light, 96); assert.equal(tunnel.textureScale, 2); assert.equal(tunnel.sky, false);
      for (const field of ['tag', 'special', 'damage', 'gravity', 'door', 'elevator', 'moverOrigins', 'threeDFloors', 'wallsOnly'])
        assert.equal(tunnel[field], undefined, `a tunnel must not inherit ${field}`);
    }
    validateProject(project);
    const geometry = sectorGeometry(project);
    for (const sectorId of result.sectorIds)
      assert.ok(geometry.find(sector => sector.id === sectorId).rings.length);
  }
});

test('the opening signature keeps cyclic order, so a vertex shuffle is a different polygon', () => {
  const points = [{ t: .2, z: 0 }, { t: .3, z: 0 }, { t: .3, z: 10 }, { t: .25, z: 5 }, { t: .2, z: 10 }];
  const project = createProject();
  const first = createWallOpening(project, { wallId: 'w1', points });
  // A rotation of the reverse order is the same polygon.
  const equivalent = [points[3], points[2], points[1], points[0], points[4]];
  assert.equal(validateWallOpening(project, { wallId: 'w1', points: equivalent }).openingId, first.openingId);
  assert.throws(() => createWallOpening(project, { wallId: 'w1', points: equivalent }), /already carries/);
  // The same corners in a different cyclic order are a different, overlapping polygon.
  const different = [points[0], points[1], points[2], points[4], points[3]];
  validateWallOpening(createProject(), { wallId: 'w1', points: different });
  assert.throws(() => validateWallOpening(project, { wallId: 'w1', points: different }), /overlap/);
  assert.throws(() => createWallOpening(project, { wallId: 'w1', points: different }), /overlap/);
});

test('splitting a wall remaps a hole inside one piece and refuses to cut through one', () => {
  const hole = [{ t: .4, z: 16 }, { t: .6, z: 16 }, { t: .6, z: 64 }, { t: .4, z: 64 }];
  const project = createProject();
  createWallOpening(project, { wallId: 'w1', points: hole });
  const snapshot = structuredClone(project);
  assert.throws(() => cutLevelGeometry(project, { mode: 'cut', a: { x: 0, y: -256 }, b: { x: 0, y: 256 } }),
    /crosses an existing opening/);
  assert.deepEqual(project, snapshot, 'a refused cut leaves the hole in place');

  const cut = -100, from = (cut + 384) / 768;
  cutLevelGeometry(project, { mode: 'cut', a: { x: cut, y: -256 }, b: { x: cut, y: 256 } });
  validateProject(project);
  const vertices = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  const pieces = project.map.walls.filter(wall => vertices.get(wall.a).y === -256 && vertices.get(wall.b).y === -256);
  const holes = pieces.flatMap(wall => (wall.openings || []).map(opening => ({ wall, opening })));
  assert.equal(holes.length, 1, 'the hole is neither duplicated nor dropped');
  const { wall, opening } = holes[0];
  const expected = hole.map(point => (point.t - from) / (1 - from));
  assert.deepEqual(opening.points.map(point => Math.round(point.t * 1e6) / 1e6),
    expected.map(value => Math.round(value * 1e6) / 1e6));
  assert.deepEqual(opening.points.map(point => point.z), hole.map(point => point.z));
  const a = vertices.get(wall.a), b = vertices.get(wall.b);
  for (const [index, point] of opening.points.entries()) {
    near(a.x + (b.x - a.x) * point.t, -384 + 768 * hole[index].t, 'the hole keeps its world position');
    assert.equal(point.z, hole[index].z);
  }

  // A cut exactly on the hole's own edge puts the whole hole in the piece that begins there.
  const second = createProject();
  createWallOpening(second, { wallId: 'w1', points: hole });
  const edge = -384 + 768 * .4;
  cutLevelGeometry(second, { mode: 'cut', a: { x: edge, y: -256 }, b: { x: edge, y: 256 } });
  validateProject(second);
  const secondVertices = new Map(second.map.vertices.map(vertex => [vertex.id, vertex]));
  const secondHoles = second.map.walls.filter(wall => secondVertices.get(wall.a).y === -256 &&
    secondVertices.get(wall.b).y === -256).flatMap(wall => wall.openings || []);
  assert.equal(secondHoles.length, 1);
  assert.ok(secondHoles[0].points.some(point => Math.abs(point.t) < 1e-6), 'the hole starts at the new piece edge');
});

test('swept tunnels refuse a split far boundary and a depth that overshoots', () => {
  const project = twoRooms();
  project.map.vertices.push({ id: 'hm', x: 0, y: -456 });
  const far = project.map.walls.find(wall => wall.id === 'hw3');
  far.b = 'hm';
  project.map.walls.push({ id: 'hw3b', a: 'hm', b: 'h4', color: '#597b9a', height: 128, solid: true,
    right: { sectorId: 'hall', offsetX: 0, offsetY: 0 } });
  const snapshot = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: TRIANGLE, depth: -200 }),
    /split across the shape/);
  assert.deepEqual(project, snapshot);

  const overshoot = twoRooms();
  const before = structuredClone(overshoot);
  assert.throws(() => extrudeWallOpening(overshoot, { wallId: 'w1', points: TRIANGLE, depth: -260 }),
    /before the requested depth/);
  assert.deepEqual(overshoot, before);
});

test('a swept tunnel with its brush and mouth holes survives a project store round trip', t => {
  const project = twoRooms();
  const result = extrudeWallOpening(project, { wallId: 'w1', points: TRIANGLE, depth: -200 });
  const directory = mkdtempSync(join(process.cwd(), '.wall-tunnel-store-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'project.json'), store = new ProjectStore(file);
  const saved = store.adopt(project);
  const reloaded = new ProjectStore(file).snapshot().project;
  assert.deepEqual(reloaded, saved.project);
  const brush = reloaded.map.brushes.find(item => item.id === result.brushId);
  assert.equal(brush?.mesh?.polygons.length, 3);
  assert.equal(reloaded.map.walls.filter(wall => wall.openings?.length === 1).length, 2);
  validateProject(reloaded);
});

test('a validated selection extrudes without being stored, and a stored hole keeps its id', () => {
  const detached = twoRooms();
  validateWallOpening(detached, { wallId: 'w1', points: TRIANGLE });
  const first = extrudeWallOpening(detached, { wallId: 'w1', points: TRIANGLE, depth: -200 });
  assert.equal(first.openingIds.length, 2);
  validateProject(detached);

  const stored = twoRooms();
  const created = createWallOpening(stored, { wallId: 'w1', points: TRIANGLE });
  const second = extrudeWallOpening(stored, { wallId: 'w1', points: TRIANGLE, depth: -200 });
  assert.equal(second.openingIds[0], created.openingId,
    'the selected hole becomes the near mouth carrying the same opening id');
  assert.notEqual(second.openingIds[1], created.openingId, 'the far mouth is its own opening');
  validateProject(stored);
});

test('a wall on a negative-depth tunnel edge is an overlap, one outside it is not', () => {
  const project = twoRooms();
  project.map.vertices.push({ id: 'e1', x: -192, y: -300 }, { id: 'e2', x: -192, y: -350 });
  project.map.walls.push({ id: 'edge', a: 'e1', b: 'e2', color: '#597b9a', height: 128, solid: true });
  const snapshot = structuredClone(project);
  assert.throws(() => extrudeWallOpening(project, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 }),
    /already lies along the edge/);
  assert.deepEqual(project, snapshot);

  const outside = twoRooms();
  outside.map.vertices.push({ id: 'e3', x: -192, y: -200 }, { id: 'e4', x: -192, y: -250 });
  outside.map.walls.push({ id: 'edge2', a: 'e3', b: 'e4', color: '#597b9a', height: 128, solid: true });
  extrudeWallOpening(outside, { wallId: 'w1', points: rectangle(.25, .75, 0, 96), depth: -200 });
  validateProject(outside);
});

test('swept apertures may meet the floor, the ceiling and the wall ends', () => {
  const shapes = [
    ['full width', [{ t: 0, z: 0 }, { t: 1, z: 0 }, { t: .5, z: 96 }]],
    ['end edge', [{ t: .5, z: 0 }, { t: 1, z: 0 }, { t: .75, z: 96 }]],
    ['ceiling', [{ t: .25, z: 32 }, { t: .75, z: 32 }, { t: .5, z: 128 }]],
  ];
  for (const [label, points] of shapes) {
    const project = twoRooms();
    const result = extrudeWallOpening(project, { wallId: 'w1', points, depth: -200 });
    assert.equal(result.mode, 'connected', label);
    assert.equal(result.openingIds.length, 2, label);
    validateProject(project);
    for (const wall of project.map.walls.filter(item => item.solid && item.openings?.length))
      assert.ok(wall.openings[0].points.every(point => Number.isFinite(point.t) && point.t >= -1e-9 && point.t <= 1 + 1e-9));
    const bounding = project.map.sectors.find(sector => sector.id === result.sectorIds[0]);
    assert.ok(bounding.floorHeight < Math.min(...points.map(point => point.z)));
    assert.ok(bounding.ceilingHeight > Math.max(...points.map(point => point.z)));
  }
});
