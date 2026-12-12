// A brush can be invisible in game and still solid.
//
// The flag is `brush.visible === false`, which a compiled map already uses for its `clip` brushes:
// the renderers and the bake skip it, the collider and the traces keep it. These are the pieces a
// mapper reaches without a compiled map — the toggle's own operation, the document that has to
// accept it, and the edits that must not quietly bring the brush back.

import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneProjectData, createProject, validateProject } from '../shared/project.js';
import { batchBrushes } from '../shared/brush-batch.js';
import { createBoxBrush, isInvisibleBrush, mergeBrushes, setBrushesVisible } from '../shared/brushes.js';
import { bakeLevelGeometry } from '../shared/world-bake.js';

/** Three boxes 64 apart, on a level with no sectors so only the brushes produce geometry. */
function project() {
  const document = createProject();
  document.events = [];
  document.map.sectors = [];
  document.map.walls = [];
  // A map with vertices and no walls is not a map, so the outline goes with them: the level is
  // made of brushes and nothing else, which is what the test is about.
  document.map.vertices = [];
  document.map.entities = [{ id: 'player', name: 'Player start', type: 'player', x: -180, y: 0, angle: 0 }];
  document.map.brushes = [];
  for (let index = 0; index < 3; index++) {
    createBoxBrush(document, { x: index * 64, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  }
  return document;
}

const drawnFaces = document => [...batchBrushes(document.map.brushes).batches.values()]
  .reduce((total, batch) => total + batch.ranges.length, 0);

test('hiding brushes is a set action over exactly the ids asked for', () => {
  const document = project();
  const [first, , third] = document.map.brushes.map(brush => brush.id);
  assert.equal(setBrushesVisible(document, [first, third], false), 2);
  assert.deepEqual(document.map.brushes.map(brush => brush.visible), [false, true, false]);
  assert.equal(isInvisibleBrush(document.map.brushes[0]), true);
  assert.equal(isInvisibleBrush(document.map.brushes[1]), false);

  setBrushesVisible(document, [first, third], true);
  assert.deepEqual(document.map.brushes.map(brush => brush.visible), [true, true, true]);

  assert.throws(() => setBrushesVisible(document, [], false), /No brush is selected/);
  assert.throws(() => setBrushesVisible(document, ['nope'], false), /no longer exists/);
  // It is a document change the validator accepts, so it survives a save and an undo.
  validateProject(document);
  document.map.brushes[0].visible = 'no';
  assert.throws(() => validateProject(document), /Brush visible flag must be boolean/);
});

test('an invisible brush is drawn by nothing and baked by nothing', () => {
  const document = project();
  const before = drawnFaces(document);
  assert.ok(before > 0);
  const middle = document.map.brushes[1].id;
  setBrushesVisible(document, [middle], false);
  const after = drawnFaces(document);
  assert.ok(after < before, `the hidden brush lost its geometry (${before} → ${after} faces)`);
  assert.ok(batchBrushes(document.map.brushes, { includeHidden: true }).edges.length > 0,
    'and the editor can still ask for its edges');

  // The bake is what the exported game draws: the brush must not be in it either, or the collider
  // would be visible in play.
  const bakedHidden = bakeLevelGeometry(document).triangles.length;
  setBrushesVisible(document, [middle], true);
  assert.equal(drawnFaces(document), before, 'showing it puts every face back');
  assert.ok(bakedHidden < bakeLevelGeometry(document).triangles.length, 'and bakes it again');
});

test('merging invisible brushes does not make the result appear', () => {
  const document = project();
  const [first, second] = document.map.brushes.map(brush => brush.id);
  setBrushesVisible(document, [first, second], false);
  const merged = mergeBrushes(document, [first, second]);
  assert.equal(merged.visible, false, 'the union of two clip volumes is still a clip volume');

  // One drawn brush in the pair is enough to make the result drawn: it has visible geometry in it.
  const document2 = project();
  const ids = document2.map.brushes.map(brush => brush.id);
  setBrushesVisible(document2, [ids[0]], false);
  assert.equal(mergeBrushes(document2, [ids[0], ids[1]]).visible, true);
});

test('a clone carries the flag, so undo restores it', () => {
  const document = project();
  setBrushesVisible(document, [document.map.brushes[0].id], false);
  const copy = cloneProjectData(document);
  assert.deepEqual(copy.map.brushes.map(brush => brush.visible), [false, true, true]);
});
