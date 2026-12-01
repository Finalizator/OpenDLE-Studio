import test from 'node:test';
import assert from 'node:assert/strict';
import { ShapeUtils, Vector2 } from 'three';
import { createMeshFace, deleteMeshComponents, editableMeshEdges, insetMeshFace, knifeMeshFace, knifeMeshEdges, knifeMeshPath, knifeMeshPaths, loopCutMesh } from '../shared/editable-mesh.js';
import { brushGeometry, brushPolygonTriangles, brushVertices, brushVolumes, brushSurfaceAt, createBoxBrush, editBrushMesh,
  moveBrush, moveBrushVertices, moveBrushEdges, brushEdgeIndexes, duplicateBrush, setBrushFaceMaterial, clipBrush } from '../shared/brushes.js';
import { volumeDistance } from '../shared/brush-trace.js';
import { batchBrushes } from '../shared/brush-batch.js';
import { collisionMesh } from '../shared/physics.js';
import { createProject, validateProject } from '../shared/project.js';
import { brushFaceUv } from '../shared/uv.js';

const cube = () => ({
  vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5],
    [2, 3, 7, 6], [3, 0, 4, 7]].map(vertices => ({ vertices, texture: 'stone' })),
});
const triangulate = (outer, hole) => ShapeUtils.triangulateShape(
  outer.map(p => new Vector2(...p)), hole.length ? [hole.map(p => new Vector2(...p))] : []);

test('mesh face, edge and corner deletion preserve open boundaries', () => {
  const mesh = cube(), original = structuredClone(mesh);
  const removedFace = deleteMeshComponents(mesh, { faces: [1] });
  assert.equal(removedFace.faces.length, 5);
  assert.equal(editableMeshEdges(removedFace).filter(edge => edge.faces.length === 1).length, 4);
  const edge = editableMeshEdges(mesh).findIndex(item => item.vertices.includes(0) && item.vertices.includes(1));
  assert.equal(deleteMeshComponents(mesh, { edges: [edge] }).faces.length, 4);
  const removedVertex = deleteMeshComponents(mesh, { vertices: [0] });
  assert.equal(removedVertex.faces.length, 6);
  assert.equal(removedVertex.faces.filter(face => face.vertices.length === 3).length, 3);
  assert.deepEqual(mesh, original);
});

test('a face can be recreated from its open boundary with consistent winding', () => {
  const mesh = deleteMeshComponents(cube(), { faces: [1] });
  const result = createMeshFace(mesh, [6, 4, 7, 5]);
  assert.equal(result.mesh.faces.length, 6);
  assert.equal(result.mesh.faces[result.face].texture, 'stone');
  assert.ok(editableMeshEdges(result.mesh).every(edge => edge.faces.length === 2));
  const face = result.mesh.faces[result.face].vertices;
  for (let i = 0; i < face.length; i++) {
    const a = face[i], b = face[(i + 1) % face.length];
    assert.ok(mesh.faces.some(other => other.vertices.some((index, pos) =>
      index === b && other.vertices[(pos + 1) % other.vertices.length] === a)));
  }
  assert.throws(() => createMeshFace(result.mesh, [4, 5, 6, 7]), /already/);
  assert.throws(() => createMeshFace(mesh, [0, 1, 2, 4]), /planar/);
  const split = createMeshFace(cube(), [4, 5, 6]);
  assert.equal(split.mesh.faces.length, 7);
  assert.deepEqual(new Set(split.mesh.faces[split.face].vertices), new Set([4, 5, 6]));
});

test('inverting a face flips its normal without moving its texture', () => {
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  setBrushFaceMaterial(project, brush.id, 0, { offsetX: 12, scaleY: 2, rotation: 30 });
  const before = brushGeometry(brush).faces[0], point = before.points[0];
  const uv = brushFaceUv(brush.faces[0], before.plane.normal, point);
  const result = editBrushMesh(project, brush.id, 'invert', [0]);
  const after = brushGeometry(brush).faces[result.faces[0]];
  assert.ok(after.plane.normal.every((value, axis) => Math.abs(value + before.plane.normal[axis]) < 1e-8));
  assert.ok(brushFaceUv(brush.faces[result.faces[0]], after.plane.normal, point)
    .every((value, index) => Math.abs(value - uv[index]) < 1e-8));
  validateProject(project);
});

test('inset creates a material-preserving inner face and border', () => {
  const result = insetMeshFace(cube(), 1, .5);
  assert.equal(result.mesh.faces.length, 10);
  assert.deepEqual(result.mesh.vertices[result.vertices[0]], [.25, .25, 1]);
  assert.ok(result.mesh.faces.every(face => face.texture === 'stone'));
  assert.throws(() => insetMeshFace(cube(), 1, 1), /offset/);
});

test('loop cut walks a closed quad strip and shares new corners', () => {
  const mesh = cube();
  const edges = editableMeshEdges(mesh);
  const edge = edges.findIndex(item => item.vertices.includes(0) && item.vertices.includes(1));
  const [a, b] = edges[edge].vertices;
  const expectedX = mesh.vertices[a][0] * .75 + mesh.vertices[b][0] * .25;
  const result = loopCutMesh(mesh, edge, .25);
  assert.equal(result.vertices.length, 4);
  assert.equal(result.mesh.faces.length, 10);
  assert.equal(editableMeshEdges(result.mesh).filter(item => item.faces.length !== 2).length, 0);
  assert.ok(result.vertices.every(index => Math.abs(result.mesh.vertices[index][0] - expectedX) < 1e-8));
  assert.throws(() => loopCutMesh(mesh, edge, 0), /inside/);
  const multiple = loopCutMesh(mesh, edge, .5, 3);
  assert.equal(multiple.vertices.length, 12);
  assert.equal(multiple.mesh.faces.length, 18);
  assert.ok(editableMeshEdges(multiple.mesh).every(item => item.faces.length === 2));
  assert.throws(() => loopCutMesh(mesh, edge, .5, 17), /count/);
});

test('loop cut crosses a triangle and ends cleanly at a border', () => {
  const mesh = { vertices: [[0, 0, 0], [4, 0, 0], [0, 4, 0]], faces: [{ vertices: [0, 1, 2] }] };
  const result = loopCutMesh(mesh, 0, .5);
  assert.equal(result.mesh.faces.length, 2);
  assert.deepEqual(result.mesh.faces.map(face => face.vertices.length), [3, 4]);
  assert.equal(result.vertices.length, 2);
});

test('knife splits a face between non-adjacent boundary corners', () => {
  const mesh = cube(), result = knifeMeshFace(mesh, 1, 4, 6);
  assert.equal(result.mesh.faces.length, 7);
  assert.deepEqual(result.mesh.faces[1].vertices, [4, 5, 6]);
  assert.deepEqual(result.mesh.faces[2].vertices, [6, 7, 4]);
  assert.throws(() => knifeMeshFace(mesh, 1, 4, 5), /non-adjacent/);
  const concave = { vertices: [[0, 0, 0], [4, 0, 0], [4, 1, 0], [1, 1, 0], [1, 4, 0], [0, 4, 0]],
    faces: [{ vertices: [0, 1, 2, 3, 4, 5] }] };
  assert.throws(() => knifeMeshFace(concave, 0, 2, 4), /inside/);
  assert.equal(knifeMeshFace(concave, 0, 0, 3).mesh.faces.length, 2);
});

test('knife splits shared edges without cracking neighboring faces', () => {
  const mesh = cube(), edges = editableMeshEdges(mesh);
  const first = edges.findIndex(edge => edge.vertices.includes(4) && edge.vertices.includes(5));
  const second = edges.findIndex(edge => edge.vertices.includes(6) && edge.vertices.includes(7));
  const result = knifeMeshEdges(mesh, 1, first, second);
  assert.equal(result.mesh.faces.length, 7);
  assert.equal(result.vertices.length, 2);
  assert.ok(result.vertices.every(index => result.mesh.faces.filter(face => face.vertices.includes(index)).length === 3));
  assert.ok(editableMeshEdges(result.mesh).every(edge => edge.faces.length === 2));
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const face = brushGeometry(brush).faces[1], edgesOfBrush = brushEdgeIndexes(brush);
  const endpoints = face.points.map(point => brushVertices(brush).findIndex(vertex => vertex.every((value, i) => value === point[i])));
  const edgeIndex = (a, b) => edgesOfBrush.findIndex(edge => edge.includes(a) && edge.includes(b));
  editBrushMesh(project, brush.id, 'knifeEdges', 1, edgeIndex(endpoints[0], endpoints[1]), edgeIndex(endpoints[2], endpoints[3]));
  validateProject(project);
  assert.equal(brush.faces.length, 7);
});

test('knife cuts a face along a boundary-to-boundary path without cracking its neighbors', () => {
  const mesh = cube(), result = knifeMeshPath(mesh, 1, [[.25, 0, 1], [.4, .4, 1], [.75, 1, 1]]);
  assert.equal(result.mesh.faces.length, 7);
  assert.ok(result.vertices.every(index => result.mesh.faces.filter(face => face.vertices.includes(index)).length >= 2));
  assert.ok(editableMeshEdges(result.mesh).every(edge => edge.faces.length === 2));
  assert.deepEqual(mesh, cube());
});

test('open knife paths can end inside a face without cracks', () => {
  const mesh = cube();
  for (const points of [
    [[.2, .2, 1], [.8, .8, 1]],
    [[.25, 0, 1], [.4, .4, 1], [.8, .8, 1]],
    [[.8, .8, 1], [.4, .4, 1], [.25, 0, 1]],
    [[.2, .2, 1], [.8, .2, 1], [.8, .8, 1], [.4, .8, 1]],
  ]) {
    const result = knifeMeshPath(mesh, 1, points, triangulate);
    const edges = editableMeshEdges(result.mesh);
    assert.ok(edges.every(edge => edge.faces.length === 2));
    for (let i = 1; i < result.vertices.length; i++)
      assert.ok(edges.some(edge => edge.vertices.includes(result.vertices[i - 1]) && edge.vertices.includes(result.vertices[i])));
    assert.ok(result.mesh.faces.every(face => face.texture === 'stone'));
  }
  assert.deepEqual(mesh, cube());
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const face = brushGeometry(brush).faces.find(item => item.plane.normal[2] > .9).index;
  const persisted = editBrushMesh(project, brush.id, 'knifePath', face, [[16, 16, 64], [48, 48, 64]], triangulate);
  validateProject(project);
  assert.ok(editableMeshEdges(persisted.mesh).every(edge => edge.faces.length === 2));
  assert.throws(() => knifeMeshPath(mesh, 1, [[.2, .2, 1], [.8, .8, 1]], () => []), /triangulate/);
});

test('closed knife paths produce a removable inner face and a triangulated ring', () => {
  const mesh = cube(), point = [.2, .2, 1];
  const triangulate = (outer, hole) => ShapeUtils.triangulateShape(outer.map(p => new Vector2(...p)), [hole.map(p => new Vector2(...p))]);
  const result = knifeMeshPath(mesh, 1, [point, [.8, .2, 1], [.8, .8, 1], [.2, .8, 1], point], triangulate);
  assert.equal(result.mesh.faces.length, 14);
  assert.ok(editableMeshEdges(result.mesh).every(edge => edge.faces.length === 2));
  assert.equal(deleteMeshComponents(result.mesh, { faces: [9] }).faces.length, 13);
  assert.throws(() => knifeMeshPath(mesh, 1, [point, [.8, .8, 1], [.8, .2, 1], [.2, .8, 1], point], triangulate), /cross/);
});

test('a closed knife cut leaves a real window when its cap is deleted', () => {
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const face = brushGeometry(brush).faces.find(item => item.plane.normal[2] > .9).index;
  const triangulate = (outer, hole) => ShapeUtils.triangulateShape(outer.map(p => new Vector2(...p)), [hole.map(p => new Vector2(...p))]);
  const first = [16, 16, 64];
  editBrushMesh(project, brush.id, 'knifePath', face, [first, [48, 16, 64], [48, 48, 64], [16, 48, 64], first], triangulate);
  validateProject(project);
  const ray = { x: 32, y: 32, z: 69 }, down = { x: 0, y: 0, z: -1 };
  assert.equal(volumeDistance(brushVolumes([brush])[0], ray, down, 100), 5);
  editBrushMesh(project, brush.id, 'delete', { faces: [face + 8] });
  validateProject(project);
  assert.equal(volumeDistance(brushVolumes([brush])[0], ray, down, 100), 69);
});

test('knife paths can cut a concave planar face without crossing its boundary', () => {
  const mesh = { vertices: [[0, 0, 0], [4, 0, 0], [4, 1, 0], [1, 1, 0], [1, 4, 0], [0, 4, 0]],
    faces: [{ vertices: [0, 1, 2, 3, 4, 5] }] };
  const result = knifeMeshPath(mesh, 0, [[0, 2, 0], [.5, 1.5, 0], [1, 2, 0]]);
  assert.equal(result.mesh.faces.length, 2);
  const interior = knifeMeshPath(mesh, 0, [[.25, 3, 0], [.5, 1.5, 0], [.5, .5, 0], [2, .5, 0]], triangulate);
  assert.ok(editableMeshEdges(interior.mesh).every(edge => edge.faces.length <= 2));
  assert.throws(() => knifeMeshPath(mesh, 0, [[4, .5, 0], [2, .5, 0], [.5, 3, 0], [0, 3, 0]]), /inside/);
});

test('a knife path crosses adjacent faces without cracks and rejects an invalid path atomically', () => {
  const mesh = cube(), paths = [
    { face: 1, points: [[.5, 0, 1], [.5, .5, 1], [.5, 1, 1]] },
    { face: 4, points: [[.5, 1, 1], [.5, 1, .5], [.5, 1, 0]] },
  ];
  const result = knifeMeshPaths(mesh, paths);
  assert.equal(result.mesh.faces.length, 8);
  assert.equal(result.vertices.length, 5);
  assert.ok(editableMeshEdges(result.mesh).every(edge => edge.faces.length === 2));
  const open = knifeMeshPaths(mesh, [paths[0], { face: 4, points: [[.5, 1, 1], [.5, 1, .5]] }], triangulate);
  assert.ok(editableMeshEdges(open.mesh).every(edge => edge.faces.length === 2));
  assert.throws(() => knifeMeshPaths(mesh, [paths[0], { face: 4, points: [[.4, 1, 1], [.5, 1, 0]] }]), /shared/);
  const disconnected = structuredClone(mesh);
  disconnected.vertices.push(...disconnected.faces[4].vertices.map(index => [...disconnected.vertices[index]]));
  disconnected.faces[4].vertices = [8, 9, 10, 11];
  assert.throws(() => knifeMeshPaths(disconnected, paths), /shared/);
  assert.deepEqual(mesh, cube());
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 1, depth: 1, height: 1 });
  const geometry = brushGeometry(brush);
  const top = geometry.faces.find(face => face.plane.normal[2] > .9).index;
  const side = geometry.faces.find(face => face.plane.normal[1] > .9).index;
  const mapped = paths.map((path, index) => ({ ...path, face: index ? side : top }));
  const before = JSON.stringify(project);
  assert.throws(() => editBrushMesh(project, brush.id, 'knifePaths',
    [mapped[0], { face: side, points: [[.4, 1, 1], [.5, 1, .5]] }]), /shared/);
  assert.equal(JSON.stringify(project), before);
  editBrushMesh(project, brush.id, 'knifePaths', mapped);
  validateProject(project);
  assert.equal(brush.faces.length, 8);
});

test('a brush converts to a persisted open mesh with boundary edges', () => {
  const project = createProject();
  const brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const originalCollisionCount = collisionMesh(project, () => []).indices.length;
  editBrushMesh(project, brush.id, 'delete', { faces: [0] });
  assert.equal(brush.faces.length, 5);
  assert.equal(brushVertices(brush).length, 8);
  assert.equal(brushGeometry(brush).edges.length, 12);
  validateProject(project);
  const restored = JSON.parse(JSON.stringify(project));
  validateProject(restored);
  assert.equal(JSON.stringify(brushGeometry(restored.map.brushes[0])), JSON.stringify(brushGeometry(brush)));
  assert.equal(batchBrushes([brush]).faces, 5);
  const collision = collisionMesh(project, () => []);
  assert.equal(collision.indices.length, originalCollisionCount - 12);
  const trace = brushVolumes([brush])[0];
  assert.equal(volumeDistance(trace, { x: -16, y: 32, z: 32 }, { x: 1, y: 0, z: 0 }, 200), 80);
  assert.equal(brushSurfaceAt([brush], 32, 32), 64);
});

test('mesh triangulation rejects self-crossing faces', () => {
  assert.throws(() => brushPolygonTriangles([[0, 0, 0], [4, 3, 0], [0, 4, 0], [3, 0, 0]]), /cross or touch/);
  assert.equal(brushPolygonTriangles([[0, 0, 0], [4, 0, 0], [4, 1, 0], [1, 1, 0], [1, 4, 0], [0, 4, 0]]).length, 4);
});

test('open meshes remain editable and cannot be clipped as convex volumes', () => {
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  editBrushMesh(project, brush.id, 'delete', { faces: [0] });
  const initial = brushVertices(brush);
  moveBrush(project, brush.id, { x: 16 });
  assert.equal(brushVertices(brush)[0][0], initial[0][0] + 16);
  const before = brushVertices(brush);
  moveBrushVertices(project, [{ brushId: brush.id, vertexIndex: 0 }], [0, 0, 8]);
  assert.equal(brushVertices(brush)[0][2], before[0][2] + 8);
  const edge = brushEdgeIndexes(brush)[0];
  const points = brushVertices(brush);
  const moved = moveBrushEdges(project, [{ brushId: brush.id, edgeIndex: 0 }], [0, 0, 8]);
  const after = brushVertices(brush), mapped = brushEdgeIndexes(brush)[moved[0].edgeIndex];
  assert.ok(edge.every(index => mapped.some(next => after[next].every((value, axis) =>
    Math.abs(value - points[index][axis] - (axis === 2 ? 8 : 0)) < 1e-6))));
  setBrushFaceMaterial(project, brush.id, 0, { offsetX: 24 });
  assert.equal(brush.faces[0].offsetX, 24);
  const copy = duplicateBrush(project, brush.id, { x: 128 });
  assert.equal(brushVertices(copy)[0][0], brushVertices(brush)[0][0] + 128);
  assert.throws(() => clipBrush(project, brush.id, { normal: [1, 0, 0], distance: 32 }), /surface meshes/);
  validateProject(project);
});

test('concave open surfaces render and collide only within their polygon', () => {
  const project = createProject(), brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 4, depth: 4, height: 4 });
  const vertices = [[0, 0, 0], [4, 0, 0], [4, 1, 0], [1, 1, 0], [1, 4, 0], [0, 4, 0]];
  brush.mesh = { vertices, polygons: [[0, 1, 2, 3, 4, 5]] };
  brush.faces = [{ ...brush.faces[0], points: [vertices[0], vertices[1], vertices[2]] }];
  validateProject(project);
  assert.equal(batchBrushes([brush]).faces, 1);
  const trace = brushVolumes([brush])[0], down = { x: 0, y: 0, z: -1 };
  assert.equal(volumeDistance(trace, { x: .5, y: 3, z: 5 }, down, 20), 5);
  assert.equal(volumeDistance(trace, { x: 3, y: 3, z: 5 }, down, 20), Infinity);
  assert.equal(brushSurfaceAt([brush], .5, 3), 0);
  assert.equal(brushSurfaceAt([brush], 3, 3), null);
});
