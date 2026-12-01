// Regressions from the 50-bug hunt, part two: CSG subtract, collapsed edits, and atomicity.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject, MAX_BRUSHES } from '../shared/project.js';
import { createBoxBrush, subtractBrush, splitBrush, clipBrush, brushBounds, brushVertices,
  createWedgeBrush, extrudeBrushFace, brushGeometry, facePlane,
  moveBrushFace, moveBrushFaces, moveBrushVertices, deleteBrushVertices, brushEdgeIndexes, moveBrushEdges,
  brushDragSelection, scaleBrush, setBrushFacePosition, facesOf } from '../shared/brushes.js';

/** Bounds come from plane intersections, so they carry float noise and signed zero. */
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} is not ${expected}`);

const box = (bounds = { x: 0, y: 0, z: 0, width: 64, height: 64, depth: 64 }) => {
  const project = createProject();
  return { project, brush: createBoxBrush(project, bounds) };
};

test('deleting selected corners closes the remaining hull and handles whole brushes atomically', () => {
  const { project, brush } = box();
  const other = createBoxBrush(project, { x: 128, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const original = structuredClone(project.map.brushes);
  const allOther = brushVertices(other).map((_, vertexIndex) => ({ brushId: other.id, vertexIndex }));
  const invalid = brushVertices(brush).slice(0, 5).map((_, vertexIndex) => ({ brushId: brush.id, vertexIndex }));
  assert.throws(() => deleteBrushVertices(project, [...allOther, ...invalid]), /valid convex|flatten/);
  assert.deepEqual(project.map.brushes, original);
  const remaining = deleteBrushVertices(project, [...allOther, { brushId: brush.id, vertexIndex: 0 }]);
  assert.deepEqual(remaining, [brush.id]);
  assert.equal(project.map.brushes.length, 1);
  assert.equal(brushVertices(brush).length, 7);
  assert.equal(brushGeometry(brush).faces.filter(face => face.points.length >= 3).length, 7);
  validateProject(project);
});

test('moving selected edges reshapes both brushes, remaps their edges, and rejects invalid moves atomically', () => {
  const { project, brush } = box();
  const other = createBoxBrush(project, { x: 128, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const edgeAt = item => {
    const vertices = brushVertices(item);
    return brushEdgeIndexes(item).findIndex(edge => edge.every(index => vertices[index][1] === 0 && vertices[index][2] === 0));
  };
  const targets = [brush, other].map(item => ({ brushId: item.id, edgeIndex: edgeAt(item) }));
  assert.ok(targets.every(target => target.edgeIndex >= 0));
  const moved = moveBrushEdges(project, targets, [0, -16, 0]);
  for (const { brushId, edgeIndex } of moved) {
    const item = project.map.brushes.find(value => value.id === brushId);
    const vertices = brushVertices(item), edge = brushEdgeIndexes(item)[edgeIndex];
    assert.ok(edge.every(index => Math.abs(vertices[index][1] + 16) < 1e-6));
  }
  const before = structuredClone(project.map.brushes);
  assert.throws(() => moveBrushEdges(project, moved, [0, 80, 0]), /merge|inside|remove/);
  assert.deepEqual(project.map.brushes, before);
});

test('interleaved edge targets and shared endpoints retain the correct mapping', () => {
  const { project, brush } = box();
  const other = createBoxBrush(project, { x: 128, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const edgeIndexes = brushEdgeIndexes(brush);
  const adjacent = edgeIndexes.findIndex((edge, index) => index > 0 && edge.some(vertex => edgeIndexes[0].includes(vertex)));
  const targets = [{ brushId: brush.id, edgeIndex: 0 }, { brushId: other.id, edgeIndex: 0 },
    { brushId: brush.id, edgeIndex: adjacent }];
  const baseline = structuredClone(project);
  const result = moveBrushEdges(project, targets, [0, -16, -16], { baseline });
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index], actual = result[index];
    assert.equal(actual.brushId, target.brushId);
    const beforeBrush = baseline.map.brushes.find(item => item.id === target.brushId);
    const afterBrush = project.map.brushes.find(item => item.id === target.brushId);
    const beforeVertices = brushVertices(beforeBrush), afterVertices = brushVertices(afterBrush);
    const expected = brushEdgeIndexes(beforeBrush)[target.edgeIndex].map(vertex =>
      beforeVertices[vertex].map((value, axis) => value + [0, -16, -16][axis]));
    const actualPoints = brushEdgeIndexes(afterBrush)[actual.edgeIndex].map(vertex => afterVertices[vertex]);
    assert.ok(expected.every(point => actualPoints.some(candidate =>
      point.every((value, axis) => Math.abs(value - candidate[axis]) < 1e-6))));
  }
  validateProject(project);
});

test('face extrusion creates a closed outward volume with the original cap material', () => {
  const { project, brush } = box();
  brush.faces[1].offsetX = 12;
  brush.faces[1].uvBasis = { u: [0, 1, 0], v: [0, 0, 1] };
  brush.visible = false;
  const before = structuredClone(brush);
  const result = extrudeBrushFace(project, brush.id, 1, 16);
  assert.deepEqual(brush, before);
  const bounds = brushBounds(result);
  for (const [key, value] of Object.entries({ x: 64, y: 0, z: 0, width: 16, depth: 64, height: 64 }))
    near(bounds[key], value, key);
  assert.equal(brushVertices(result).length, 8);
  assert.equal(result.faces[1].offsetX, 12);
  assert.deepEqual(result.faces[1].uvBasis, brush.faces[1].uvBasis);
  assert.equal(result.faces[2].uvBasis, undefined);
  assert.equal(result.visible, false);
  validateProject(project);
});

test('extrusion follows a sloped face and refuses invalid distances without mutation', () => {
  const project = createProject();
  const brush = createWedgeBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const plane = facePlane(brush.faces[4]);
  const result = extrudeBrushFace(project, brush.id, 4, 20);
  const geometry = brushGeometry(result);
  assert.ok(geometry.faces.every(face => face.points.length >= 3));
  for (const point of geometry.faces[1].points)
    near(point.reduce((sum, value, index) => sum + value * plane.normal[index], 0), plane.distance + 20, 'cap');
  validateProject(project);
  const before = structuredClone(project.map.brushes);
  for (const distance of [0, -1, NaN, Infinity])
    assert.throws(() => extrudeBrushFace(project, brush.id, 4, distance), /positive/);
  assert.throws(() => extrudeBrushFace(project, brush.id, 99, 1), /face/);
  assert.deepEqual(project.map.brushes, before);
});

test('directional extrusion can keep the requested normal thickness and rejects inward directions', () => {
  const { project, brush } = box();
  const result = extrudeBrushFace(project, brush.id, 1, 16, { direction: [1, 0, 1], even: true });
  const bounds = brushBounds(result);
  near(bounds.x, 64, 'base x');
  near(bounds.width, 16, 'normal thickness');
  near(bounds.height, 80, 'slanted height');
  assert.equal(brushVertices(result).length, 8);
  validateProject(project);
  const before = structuredClone(project.map.brushes);
  for (const direction of [[-1, 0, 0], [0, 0, 1], [0, 0, 0], [Infinity, 0, 0]])
    assert.throws(() => extrudeBrushFace(project, brush.id, 1, 16, { direction }), /direction/i);
  assert.deepEqual(project.map.brushes, before);
});

test('moving selected faces is atomic across brushes and live drags use the baseline', () => {
  const { project, brush } = box({ x: 0, y: 0, z: 0, width: 128, height: 64, depth: 64 });
  const other = createBoxBrush(project, { x: 256, y: 0, z: 0, width: 64, height: 64, depth: 64 });
  const targets = [{ brushId: brush.id, faceIndex: 1 }, { brushId: other.id, faceIndex: 1 }];
  const before = structuredClone(project);
  assert.throws(() => moveBrushFaces(project, targets, -80), /flatten/);
  assert.deepEqual(project, before);
  const selection = { kind: 'brushFace', id: brush.id, face: 1, selectedFaces: targets };
  brushDragSelection(project, before, selection, 'move', { distance: 16 });
  brushDragSelection(project, before, selection, 'move', { distance: 24 });
  near(brushBounds(brush).width, 152, 'first width');
  near(brushBounds(other).width, 88, 'second width');
  validateProject(project);
});

test('moving multiple planes of one brush uses their original geometry', () => {
  const { project, brush } = box();
  moveBrushFaces(project, [{ brushId: brush.id, faceIndex: 0 }, { brushId: brush.id, faceIndex: 1 }], 8);
  near(brushBounds(brush).x, -8, 'minimum x');
  near(brushBounds(brush).width, 80, 'width');
});

test('3D brush group movement applies to every brush without accumulating', () => {
  const { project, brush } = box();
  const other = createBoxBrush(project, { x: 128, y: 0, z: 0, width: 64, height: 64, depth: 64 });
  const baseline = structuredClone(project);
  const selection = { kind: 'brush', id: brush.id, group: [brush.id, other.id] };
  brushDragSelection(project, baseline, selection, 'move', { x: 16 });
  brushDragSelection(project, baseline, selection, 'move', { x: 32 });
  near(brushBounds(brush).x, 32, 'first x');
  near(brushBounds(other).x, 160, 'second x');
});

test('moving an edge of selected brush corners builds a valid hull and remaps the corners', () => {
  const { project, brush } = box();
  const vertices = brushVertices(brush);
  const indexes = vertices.flatMap((point, index) => point[0] === 64 && point[2] === 64 ? [index] : []);
  assert.equal(indexes.length, 2);
  const targets = indexes.map(vertexIndex => ({ brushId: brush.id, vertexIndex }));
  const baseline = structuredClone(project);
  const remapped = moveBrushVertices(project, targets, [16, 0, 0], { baseline });
  const result = brushVertices(brush);
  assert.equal(remapped.length, 2);
  for (const { vertexIndex } of remapped) near(result[vertexIndex][0], 80, 'moved corner x');
  near(brushBounds(brush).width, 80, 'new width');
  moveBrushVertices(project, targets, [24, 0, 0], { baseline });
  near(brushBounds(brush).width, 88, 'baseline width');
  validateProject(project);
});

test('invalid multi-corner edits leave every brush untouched', () => {
  const { project, brush } = box();
  const other = createBoxBrush(project, { x: 128, y: 0, z: 0, width: 64, height: 64, depth: 64 });
  const vertices = brushVertices(brush);
  const corner = vertices.findIndex(point => point[0] === 0 && point[1] === 0 && point[2] === 0);
  const allOther = brushVertices(other).map((_, vertexIndex) => ({ brushId: other.id, vertexIndex }));
  const before = structuredClone(project);
  assert.throws(() => moveBrushVertices(project, [...allOther, { brushId: brush.id, vertexIndex: corner }], [64, 0, 0]), /merge/);
  assert.deepEqual(project, before);
});

test('moving all corners preserves face materials and imported UV bases', () => {
  const { project, brush } = box();
  brush.faces.forEach((face, index) => {
    face.offsetX = index * 8;
    face.uvBasis = { u: [0, 1, 0], v: [0, 0, 1] };
  });
  const originals = structuredClone(brush.faces);
  const targets = brushVertices(brush).map((_, vertexIndex) => ({ brushId: brush.id, vertexIndex }));
  moveBrushVertices(project, targets, [16, -8, 24]);
  for (const [index, face] of brush.faces.entries()) {
    assert.equal(face.offsetX, originals[index].offsetX);
    assert.deepEqual(face.uvBasis, originals[index].uvBasis);
  }
  validateProject(project);
});

test('hunt 50: subtract carves the cutter out of the brush it shaves', () => {
  // Before: the two early answers in `splitBrush` named the halves the other way round, so a cutter
  // that touched a brush face put the *whole* brush on the "outside" pile: Subtract reported success
  // and changed nothing, which is the most common use of it (cutting a doorway into a wall).
  const { project, brush } = box();
  const cutter = createBoxBrush(project, { x: -8, y: 0, z: 0, width: 16, height: 64, depth: 64 });
  const pieces = subtractBrush(project, brush.id, [cutter.id]);
  assert.equal(pieces.length, 1);
  const carved = brushBounds(pieces[0]);
  near(carved.x, 8, 'shaved x');
  near(carved.width, 56, 'shaved width');
});

test('hunt 50: subtract keeps the far half when the cutter covers half the brush', () => {
  const { project, brush } = box();
  const cutter = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 32, height: 64, depth: 64 });
  const pieces = subtractBrush(project, brush.id, [cutter.id]);
  assert.equal(pieces.length, 1);
  near(brushBounds(pieces[0]).x, 32, 'half x');
  near(brushBounds(pieces[0]).width, 32, 'half width');
});

test('hunt 50: subtract of a cutter inside the brush is still the shell', () => {
  const { project, brush } = box();
  const cutter = createBoxBrush(project, { x: 16, y: 16, z: 16, width: 32, height: 32, depth: 32 });
  const pieces = subtractBrush(project, brush.id, [cutter.id]);
  assert.equal(pieces.length, 6, 'six walls around the hole');
  for (const piece of pieces) assert.ok(brushVertices(piece).length >= 4);
});

test('hunt 50: subtract of a cutter that contains the brush removes it', () => {
  const { project, brush } = box();
  const cutter = createBoxBrush(project, { x: -32, y: -32, z: -32, width: 256, height: 256, depth: 256 });
  subtractBrush(project, brush.id, [cutter.id]);
  assert.equal(project.map.brushes.some(item => item.id === brush.id), false);
});

test('hunt 50: split names the half the normal points at as the front', () => {
  const { brush } = box();
  const { front, back } = splitBrush(brush, { normal: [1, 0, 0], distance: 32 });
  assert.ok(front && back);
  near(brushBounds(front).x, 32, 'front is the +x half');
  near(brushBounds(back).x, 0, 'back is the -x half');
  // A brush entirely on one side is that whole half, and `untouched` says no cut was made.
  const outside = splitBrush(brush, { normal: [1, 0, 0], distance: -10 });
  assert.equal(outside.front, brush);
  assert.equal(outside.back, null);
  const behind = splitBrush(brush, { normal: [1, 0, 0], distance: 100 });
  assert.equal(behind.front, null);
  assert.equal(behind.back, brush);
});

test('splitting a brush respects project and face limits without changing it', () => {
  const { project, brush } = box();
  const plane = { normal: [1, 0, 0], distance: 32 };
  const original = structuredClone(brush);
  project.map.brushes = Array(MAX_BRUSHES).fill(brush);
  assert.throws(() => clipBrush(project, brush.id, plane, { keepBoth: true }), /at most/);
  assert.equal(project.map.brushes.length, MAX_BRUSHES);
  assert.deepEqual(brush, original);
  project.map.brushes = [brush];
  brush.faces = Array.from({ length: 64 }, (_, index) => structuredClone(original.faces[index % 6]));
  const faces = structuredClone(brush.faces);
  assert.throws(() => clipBrush(project, brush.id, plane, { keepBoth: true }), /64 faces/);
  assert.deepEqual(brush.faces, faces);
});

test('hunt 50: a face pushed through the far side is refused and leaves the brush intact', () => {
  const { project, brush } = box();
  // Before: the edit was written into `brush.faces` before the check, and there was no check at all
  // — a brush could be stored with no corners: invisible, unselectable, saved, unsalvageable.
  assert.throws(() => moveBrushFace(project, brush.id, 0, -200), /flatten/);
  const after = project.map.brushes[0];
  assert.equal(brushVertices(after).length, 8, 'the refused move did not touch the brush');
  const intact = brushBounds(after);
  for (const [key, value] of Object.entries({ x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 })) near(intact[key], value, key);
  near(facesOf(after)[0].points[0][0], 0, 'the face is where it was');
});

test('hunt 50: scaling a brush to zero is refused instead of storing an empty brush', () => {
  const { project, brush } = box();
  assert.throws(() => scaleBrush(project, brush.id, [32, 32, 32], [1, 1, 0]), /flatten/);
  assert.throws(() => scaleBrush(project, brush.id, [32, 32, 32], [-1, 1, 1]), /flatten/);
  assert.equal(brushVertices(project.map.brushes[0]).length, 8);
});

test('hunt 50: dragging a 2D grip past the opposite edge stops one unit short', () => {
  const { project, brush } = box();
  // The inspector already clamps a typed width to 1; the grip did not, and a brush dragged inside
  // out became a zero-vertex ghost.
  setBrushFacePosition(project, brush.id, 0, 1, -50);
  const after = brushBounds(project.map.brushes[0]);
  near(after.x, 0, 'grip x');
  near(after.width, 1, 'grip width');
  setBrushFacePosition(project, brush.id, 0, -1, 500);
  const flipped = brushBounds(project.map.brushes[0]);
  near(flipped.x, 0, 'other grip x');
  near(flipped.width, 1, 'other grip width');
});
