// Regressions from the second engine-wide hunt, round three.
//
// Each test names the behaviour that was wrong before the fix and asserts the GZDoom/Doom
// authority for it, so a revert fails here rather than in a playtest.

import test from 'node:test';

const triangulate = (outer, holes) => ShapeUtils.triangulateShape(outer.map(point => new Vector2(point.x, point.y)),
  holes.map(ring => ring.map(point => new Vector2(point.x, point.y))));
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createBoxBrush, createWedgeBrush, mergeBrushes, setBrushKind, isWaterBrush, brushDragSelection, facesOf,
  facePlane, brushVertices, brushBounds } from '../shared/brushes.js';
import { brushVolumes } from '../shared/brushes.js';
import { parseBsp } from '../shared/bsp.js';
import { lowerTextureTop } from '../shared/uv.js';
import { collisionMesh, PHYSICS_SCALE } from '../shared/physics.js';
import { spritePlacement, spriteWorldBox } from '../shared/entity-visuals.js';
import { waterAt, waterVolumes } from '../shared/water.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { createSaveStore } from '../shared/player-saves.js';
import { saveRecordIntact } from '../shared/save-game.js';
import { undoDepthFor } from '../shared/undo-depth.js';
import { sectionsForPanel } from '../shared/window-sync.js';
import { advancePathTweens, startPathTween } from '../shared/timesheet.js';
import { createSpriteIndex } from '../shared/sprite-animation.js';
import { buildStringTable, parseLanguage, resolveString } from '../shared/language.js';
import { addSceneObject, newScene, setSceneObjectAsset } from '../shared/scenes.js';
import { entityRepresentation } from '../shared/entity-visuals.js';
import { volumeAxis, dragSelection } from '../shared/scene-edit.js';
import { physicsVolume } from '../shared/areas.js';
import { sceneNodeDimensions } from '../shared/scene-nodes.js';
import { createLevelStatistics } from '../shared/intermission.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { importSBarInfo } from '../shared/sbarinfo.js';
import { ShapeUtils, Vector2 } from 'three';

test('a merge of like brushes keeps what the parts were, so a pool stays swimmable', () => {
  // `mergeBrushes` copied the union's geometry and the shared `visible` flag and nothing else, so
  // merging two water volumes answered a dry solid, and merging two passthrough objects answered a
  // wall: `brushVolumes` went 0 -> 1 and the player collided with a pool.
  const project = createProject();
  const first = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const second = createBoxBrush(project, { x: 64, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  first.passable = true; second.passable = true;
  setBrushKind(project, first.id, 'water', { surface: 1 });
  setBrushKind(project, second.id, 'water', { surface: 1 });
  const merged = mergeBrushes(project, [first.id, second.id]);
  assert.equal(merged.passable, true, 'the union of two passthrough objects is passthrough');
  assert.equal(isWaterBrush(merged), true, 'the union of two water volumes is water');
  assert.equal(merged.water.surface, 1, 'and keeps the water surface it was given');
  assert.equal(brushVolumes([merged]).length, 0, 'so it is still not a collider');
  validateProject(project);

  // A merge of mixed kinds is still solid: the mapper joined a wall to a pool on purpose.
  const other = createProject();
  const wall = createBoxBrush(other, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const pool = createBoxBrush(other, { x: 64, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  setBrushKind(other, pool.id, 'water');
  const solid = mergeBrushes(other, [wall.id, pool.id]);
  assert.equal(solid.passable, undefined);
  assert.equal(isWaterBrush(solid), false);
  assert.equal(brushVolumes([solid]).length, 1);
});

test('a live 3D drag that would collapse a brush leaves it at its last valid shape', () => {
  // `brushDragSelection` wrote `target.faces` itself instead of going through `commit`, so the
  // flatten guard every other edit passes was skipped: a face dragged through its opposite side, or
  // a corner dropped onto another corner, stored a brush with no corners — invisible, unselectable,
  // saved into the map, and unsalvageable without undo.
  const project = createProject();
  const brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 64, depth: 64, height: 64 });
  const baseline = structuredClone(project);
  const plusX = facesOf(brush).findIndex(face => facePlane(face).normal[0] > .9);
  brushDragSelection(project, baseline, { kind: 'brushFace', id: brush.id, face: plusX, distance: -200 }, 'move', {});
  const after = project.map.brushes.find(item => item.id === brush.id);
  assert.equal(brushVertices(after).length, 8, 'the brush kept its corners');
  // Plane intersections carry signed zero and float noise, so the size is what is asserted.
  const bounds = brushBounds(after);
  assert.deepEqual([bounds.width, bounds.depth, bounds.height], [64, 64, 64]);

  const collapsed = structuredClone(project);
  const corner = brushVertices(after)[0];
  brushDragSelection(project, collapsed, { kind: 'brushVertex', id: brush.id, index: 0,
    target: [64 - corner[0], 64 - corner[1], 64 - corner[2]] }, 'move', {});
  const vertex = project.map.brushes.find(item => item.id === brush.id);
  assert.equal(brushVertices(vertex).length, 8, 'dropping a corner onto its opposite is refused');
  validateProject(project);
});

test('a Quake 2 map is read from its own lump table, not Quake 1’s', () => {
  // `bspInfo` has accepted `IBSP` version 38 and called it Quake 2 for a long time, but `brushSource`
  // read the Quake 1 numbers: texinfo at lump 6 is a Quake 2 map's *faces* and lump 16 is its
  // *pop*, so a spec-conformant file imported as a level with no geometry in it at all.
  const BOX = 128;
  const entities = Buffer.from('{"classname" "worldspawn"\n"message" "Q2 box"\n}\n', 'latin1');
  const planes = Buffer.alloc(6 * 20);
  [[[-1, 0, 0], 0], [[1, 0, 0], BOX], [[0, -1, 0], 0], [[0, 1, 0], BOX], [[0, 0, -1], 0], [[0, 0, 1], BOX]]
    .forEach(([normal, distance], index) => {
      const at = index * 20;
      normal.forEach((value, axis) => planes.writeFloatLE(value, at + axis * 4));
      planes.writeFloatLE(distance, at + 12);
    });
  // `dtexinfo_t`: two `vecs[3]`, the flags and value words, then the 32-byte texture name.
  const texinfo = Buffer.alloc(64);
  texinfo.write('e1u1/floor', 32, 'latin1');
  const brushes = Buffer.alloc(12);
  brushes.writeInt32LE(0, 0); brushes.writeInt32LE(6, 4); brushes.writeInt32LE(1, 8); // contents 1 = solid
  const sides = Buffer.alloc(6 * 4);
  for (let index = 0; index < 6; index++) { sides.writeUInt16LE(index, index * 4); sides.writeInt16LE(0, index * 4 + 2); }
  const lumps = Array.from({ length: 19 }, () => Buffer.alloc(0));
  lumps[0] = entities; lumps[1] = planes; lumps[5] = texinfo; lumps[14] = brushes; lumps[15] = sides;
  const directoryEnd = 8 + 19 * 8;
  let offset = directoryEnd;
  const directory = lumps.map(payload => { const entry = { offset, length: payload.length }; offset += payload.length; return entry; });
  const header = Buffer.alloc(directoryEnd);
  header.write('IBSP', 0, 'latin1'); header.writeInt32LE(38, 4);
  directory.forEach((lump, index) => { header.writeInt32LE(lump.offset, 8 + index * 8); header.writeInt32LE(lump.length, 12 + index * 8); });
  const parsed = parseBsp(Buffer.concat([header, ...lumps]), { name: 'box.bsp' });
  const brushesOut = parsed.entities.flatMap(entity => entity.brushes || []);
  assert.equal(brushesOut.length, 1, 'the solid box is one brush');
  assert.equal(brushesOut[0].faces.length, 6, 'with six faces');
  assert.ok(brushesOut[0].faces.every(face => face.texture === 'e1u1/floor'), 'named from the texinfo record');
  assert.deepEqual(parsed.warnings.filter(warning => /no brush lump|no solid space/.test(warning)), []);
});

test('a lower texture pegged to its bottom sits on the front floor, not the front ceiling', () => {
  // GZDoom's `HWWall::DoTexture` for `RENDERWALL_BOTTOM` takes the back floor as the reference and
  // adds `renderHeight - (backfloor - frontfloor)` when `ML_DONTPEGBOTTOM` is set, which is the
  // front floor plus one scaled texture height. The renderer used the front *ceiling*, so a lower
  // texture on a pegged line was drawn wherever the ceiling happened to be — near the top of a tall
  // room, and nowhere near the bottom of the gap it is meant to fill.
  assert.equal(lowerTextureTop({ frontFloor: 0, backFloor: 32 }), 32, 'top-pegged is the back floor');
  assert.equal(lowerTextureTop({ frontFloor: 0, backFloor: 32, pegged: true, textureHeight: 128 }), 128);
  assert.equal(lowerTextureTop({ frontFloor: 64, backFloor: 96, pegged: true, textureHeight: 64, scale: 2 }), 192,
    'the scaled height is what one picture covers');
});

test('a sky ceiling is a ceiling to the collider, not only to the sky pass', () => {
  // `collisionMesh` skipped the ceiling triangle of a sector whose flat is F_SKY1, so that the sky
  // could be drawn there. Collision copied a drawing rule: with a single physics object in the
  // level every outdoor sector lost its roof, and an Archvile blast carried the player 500 units
  // out of the map. GZDoom clamps at `ceilingz` whatever is drawn on the plane.
  const project = createProject();
  project.events = [];
  project.map.sectors[0].ceilingHeight = 128;
  const ceilingTriangles = () => {
    const mesh = collisionMesh(project, triangulate);
    let count = 0;
    for (let index = 0; index < mesh.positions.length; index += 3)
      if (Math.abs(mesh.positions[index + 1] * PHYSICS_SCALE - 128) < 1e-6) count++;
    return count;
  };
  const sky = ceilingTriangles();
  assert.ok(sky > 0, 'the ceiling is there when the flat is a sky');
  project.map.sectors[0].sky = false;
  assert.equal(ceilingTriangles(), sky, 'and it is the same ceiling when it is not');
});

test('a sloped water body reports its own surface, not the top of its bounding box', () => {
  // The water line was the bounding box top. A pool whose top is not level — rotated, or built as a
  // wedge — draws a sloping surface, so the reported line stood up to a brush height above the
  // water: a swimmer 28 units under the surface was told their head was under it, and `waterAt`
  // answered a depth four times the real one.
  const project = createProject();
  project.events = [];
  const box = createBoxBrush(project, { x: -128, y: -128, z: 0, width: 256, depth: 256, height: 128 });
  setBrushKind(project, box.id, 'water', {});
  assert.equal(waterAt(waterVolumes(project.map.brushes), [0, 0, 64]).surfaceZ, 128, 'a level pool is its own top');

  const slope = createProject();
  slope.events = [];
  // A wedge over the same footprint: the top falls from 128 at its low edge to 0 at the far side.
  const wedge = createWedgeBrush(slope, { x: -128, y: -128, z: 0, width: 256, depth: 256, height: 128 });
  setBrushKind(slope, wedge.id, 'water', {});
  const volumes = waterVolumes(slope.map.brushes);
  const high = waterAt(volumes, [-127, -127, 8]).surfaceZ;
  const low = waterAt(volumes, [-127, 100, 8]).surfaceZ;
  assert.ok(high < 128 && high > 100, `the water line follows the slope up to ${high.toFixed(1)}`);
  assert.ok(low < 40 && low > 0, `and down to ${low.toFixed(1)}`);
  assert.ok(high - low > 60, 'the two lines are a slope apart, not one flat box top');
  const depth = waterAt(volumes, [-127, -127, 8]).depth;
  assert.ok(Math.abs(depth - (high - 8)) < 1e-6, `the depth is measured from that line (${depth.toFixed(1)})`);
});

test('a straight object keeps the authored modelTilt key, so its own save can load', () => {
  // `setEntityTilt` deleted the field when both angles were zero. `modelTilt` is authored, and the
  // save compares every authored key against the template, so the engine's own output failed its own
  // load with "entity … modelTilt is missing (an addon changed the runtime state)" — after which
  // nothing could be saved for the rest of the level.
  const project = createProject();
  project.events = [];
  project.map.entities.find(entity => entity.id === 'pickup').modelTilt = { pitch: 15, roll: 0 };
  project.events.push({ id: 'straighten', enabled: true, once: true, condition: { type: 'onStart' },
    actions: [{ type: 'setEntityTilt', entityId: 'pickup', pitch: 0, roll: 0 }] });
  const state = createRuntime(project);
  stepRuntime(project, state, 1 / 35, new Set());
  const live = state.entities.find(entity => entity.id === 'pickup');
  assert.deepEqual(live.modelTilt, { pitch: 0, roll: 0 }, 'the tilt is straightened, not the key removed');
});

test('a save screen calls a checksum-mismatched slot damaged, not healthy', () => {
  // The label was built from the record alone, so a slot whose snapshot no longer matched its
  // checksum advertised a healthy save and then refused to load — the exact report that screen is
  // written to avoid.
  const record = { version: 1, identity: 'on-1:abc', levelId: 'MAP01', createdAt: new Date().toISOString(),
    snapshot: { type: 'object', value: [] }, physicsData: null, checksum: 'deadbeef' };
  assert.equal(saveRecordIntact(record), false);
  const memory = new Map();
  const storage = { getItem: key => memory.has(key) ? memory.get(key) : null, setItem: (key, value) => memory.set(key, value),
    removeItem: key => memory.delete(key), key: index => [...memory.keys()][index] ?? null, get length() { return memory.size; } };
  const store = createSaveStore(storage, { identity: 'on-1:abc' });
  store.writeSlot(1, record);
  assert.match(store.slotLabels()[0], /^Damaged: /);
});

test('the undo budget is charged for the terrain and text a snapshot copies', () => {
  // `snapshotWeight` counted records and no blobs, so one 5 MiB sculpt still bought a forty-step
  // history — 213 MiB against the 48 MiB budget this module exists to keep.
  const project = createProject();
  const before = undoDepthFor(project);
  project.terrain = { sculpt: { data: 'A'.repeat(5 * 1024 * 1024) } };
  assert.ok(undoDepthFor(project) < before, `the history shrank (${undoDepthFor(project)} < ${before})`);
  assert.ok(undoDepthFor(project) <= 10, 'a five-megabyte sculpt cannot buy forty steps');
});

test('a detached panel that edits the project is allowed to send its sections back', () => {
  // `sectionsForPanel` answered `[]` for scriptlets, addons and the skybox, so `mergeFromPeer` kept
  // the hub's copy of everything: installing a scriptlet in a detached window looked like it worked
  // and then vanished.
  for (const panel of ['scriptlets', 'addons', 'skybox'])
    assert.ok(sectionsForPanel(panel).length > 0, `${panel} declares the sections it writes`);
  assert.ok(sectionsForPanel('scriptlets').includes('events'));
});

test('a finished route stops owning the object it moved', () => {
  // `state.pathCompleted` was only ever set, never cleared, and the physics reads it as "a tween owns
  // this object's height" — so an object that had finished a route never rode a lift again.
  const project = createProject();
  project.paths = [{ id: 'route', name: 'Route', closed: false, points: [
    { id: 'a', x: 0, y: 0, z: 0, curve: 1 }, { id: 'b', x: 64, y: 0, z: 0, curve: 1 }] }];
  const crate = project.map.entities.find(entity => entity.id === 'pickup');
  const state = createRuntime(project);
  startPathTween(state, { entityId: crate.id, pathId: 'route', seconds: 1 });
  advancePathTweens(project, state, 1);
  assert.deepEqual(state.pathCompleted, [crate.id], 'the frame it finished is reported once');
  advancePathTweens(project, state, 1);
  assert.deepEqual(state.pathCompleted, [], 'and not for every frame after it');
});

test('LANGUAGE escapes follow GZDoom, and a translation file is not the game language', () => {
  // `\\c` is a colour escape in GZDoom, not a literal backslash: keeping it printed `ckUSEcj` on
  // screen. And a `language.deu` file is not the game's language — merging it put German strings in
  // an English game for every key the English file did not translate.
  // `\c` becomes the escape character and the colour letter after it is left for the font, exactly
  // as `FStringTable::ProcessEscapes` leaves it.
  assert.equal(resolveString(parseLanguage('AOT = "Press \\ckUSE\\cj to rewind.";'), '$AOT'),
    'Press \x1ckUSE\x1cj to rewind.');
  assert.equal(resolveString(parseLanguage('Q = "a\\\\b \\q";'), '$Q'), 'a\\b q', 'an unknown escape collapses to its letter');
  const table = buildStringTable([{ name: 'language.deu', text: 'ONLY_DE = "Deutsch";' },
    { name: 'language.enu', text: 'ONLY_EN = "English";' }]);
  assert.deepEqual(Object.keys(table), ['ONLY_EN']);
  // The table has no German text at all, so the key falls back to the readable label `resolveString`
  // derives from it rather than to the translator's string.
  assert.notEqual(resolveString(table, '$ONLY_DE'), 'Deutsch');
});

test('dropping a model on a screen node replaces the screen, as the message says', () => {
  // The model branch set `modelAsset` and left `projector` in place, and `entityRepresentation` tests
  // the projector first: the game went on drawing the video plane while the scene canvas drew the
  // model, and the status bar said the model was set.
  const scene = newScene('S');
  const node = addSceneObject(scene, { name: 'Screen', nodeKind: 'projector', projector: { assetId: 'clip', width: 128, height: 72 } });
  assert.match(setSceneObjectAsset(scene, node.id, { id: 'rock', name: 'rock.glb', kind: 'model' }), /Model rock.glb/);
  assert.equal(node.projector, undefined, 'the screen is gone');
  assert.equal(node.modelAsset, 'rock');
  assert.equal(entityRepresentation(node), 'model', 'and the game draws the model');
});

test('a round volume drags with its radius, and a capsule is never shorter than its width', () => {
  // `volumeAxis` read the stored box width for a shape drawn and tested by its radius, so the first
  // pointer move on a 200-radius sphere set it to 48. And a capsule 96 tall with a radius of 200 is a
  // 400-unit sphere to Rapier, while the overlay and the scene pivot drew it a quarter high.
  const project = createProject();
  project.map.entities.push({ id: 'ball', name: 'Ball', type: 'zone', x: 0, y: 0, angle: 0,
    area: { shape: 'sphere', width: 96, height: 400, depth: 96, radius: 200 } });
  assert.equal(volumeAxis(project, 'ball', 'x').size, 400, 'the handle spans the sphere, not its box');
  const before = structuredClone(project);
  dragSelection(project, before, { kind: 'entity', id: 'ball' }, 'form',
    { sizes: { width: volumeAxis(before, 'ball', 'x').size }, offset: null }, 0);
  assert.equal(project.map.entities.find(entity => entity.id === 'ball').area.radius, 200, 'the sphere survives the drag');
  const body = { id: 'crate', name: 'Crate', type: 'decoration', x: 0, y: 0, angle: 0,
    physics: { body: 'fixed', shape: 'capsule', width: 96, height: 96, depth: 96, radius: 200, mass: 1 } };
  const volume = physicsVolume(body, 0);
  assert.equal(volume.half.height, 200, 'the collider is as tall as it is wide');
  assert.equal(volume.center.z, 200, 'and it sits on the floor');
  assert.equal(sceneNodeDimensions({ ...body, nodeKind: 'body' }).height, 400, 'the pivot agrees');
});

test('a secret sector is special 9 or the SECRET_MASK bit, not bit 7', () => {
  // GZDoom marks a secret with `SECRET_MASK` (`0x0400`, `xlat/doom.txt`: "sector 9 = SECRET_MASK"),
  // and a UDMF map writes that bit itself. Testing 128 meant no UDMF level ever counted a secret.
  const stats = createLevelStatistics([], [{ id: 'doom', special: 9 }, { id: 'udmf', special: 0x400 },
    { id: 'plain', special: 0 }, { id: 'damage', special: 20 }]);
  assert.deepEqual([...stats.secretSectors], ['doom', 'udmf']);
});

test('an imported SBARINFO string is right-aligned on its coordinate, as GZDoom draws it', () => {
  // `CommandDrawString` defaults to ALIGN_RIGHT and `RealignString` moves x left by the string's
  // width, so the coordinate is the string's right edge. Importing it left-aligned shifted every
  // label by its own width, into its neighbour or off the clipped HUD edge.
  const project = installEngineScripts(createProject(), { includeHUD: false });
  const warnings = [];
  const assets = { assets: project.assets, has: () => false, get: () => null };
  importSBarInfo(project, assets, [{ name: 'test/SBARINFO',
    source: 'statusbar fullscreen, fullscreenoffsets { drawstring SMALLFONT, untranslated, "HELLO", 100, 5; }' }], warnings);
  const text = project.hud.elements.find(element => element.type === 'text');
  assert.equal(text.align, 'right');
  assert.equal(text.x + text.width, 100, 'the string ends where the coordinate says');
});

test('a mirrored rotation view is expressed as a negated width, and the box still measures it', () => {
  // Doom mirrors views 2/8, 3/7 and 4/6 rather than storing a second picture. The renderer carries
  // that as a negative `sprite.scale.x`, which `UprightSpriteMaterial` now keeps the sign of (see
  // `tools/automation/scenarios/sprite-mirror.mjs`, which renders one and reads the pixels back);
  // the editor's selection box must still be the object's footprint, so it takes the magnitude.
  const entity = { id: 'z', type: 'enemy', x: 10, y: 20, angle: 0 };
  const asset = { width: 32, height: 56, offsetX: 16, offsetY: 56 };
  const upright = spritePlacement(entity, asset, 0);
  const mirrored = spritePlacement(entity, asset, 0, { flip: true });
  assert.equal(upright.drawWidth, 32);
  assert.equal(mirrored.drawWidth, -32, 'the mirror is the sign of the width, not a second picture');
  assert.equal(mirrored.height, upright.height);
  const box = spriteWorldBox(mirrored.centre, mirrored.drawWidth, mirrored.height);
  assert.ok(Math.abs((box.max[0] - box.min[0]) - 32) < 1e-9, 'the box is the footprint, whichever way the picture faces');
});

test('the eight sprite views face the way the monster walks, and no other', () => {
  // Doom stores a mirror *inside* a pair of rotations (`POSSA2A8` is rotation 2 and its mirror for
  // rotation 8) and draws the eight views from the thing's own facing. With the relative bearing
  // the wrong way round, the mirrored member landed on the side the thing was already turned
  // towards: every walking monster crossed its view facing backwards ("moonwalking"), while the
  // front and back views stayed correct, which is what made it hard to see in the data.
  const rotations = Array.from({ length: 8 }, (_, view) => ({ assetId: `view${view}`, flip: view > 4 }));
  const project = { assets: [{ id: 'GUARD', name: 'GUARDA1', width: 40, height: 56, offsetX: 20, offsetY: 56, rotations }],
    spriteClips: [] };
  const index = createSpriteIndex(project);
  const state = { time: 0, player: { x: 0, y: 0 }, spriteAnimations: new Map() };
  const guard = { id: 'guard', type: 'enemy', x: 200, y: 0, angle: 0, spriteAsset: 'GUARD', spriteStates: {} };
  const at = degrees => index.view(state, guard, { x: guard.x + Math.cos(degrees * Math.PI / 180) * 100,
    y: guard.y + Math.sin(degrees * Math.PI / 180) * 100 });
  // Standing in front of the thing shows it head-on; behind it shows its back. Those two views are
  // the ones a wrong mirror leaves alone, so they pin the frame of reference.
  assert.equal(at(0).assetId, 'view0', 'head-on');
  assert.equal(at(180).assetId, 'view4', 'from behind');
  // The thing faces +x. A viewer at +y is on its *left*, where the lump's own artwork faces the
  // viewer's left — the mirrored member of the pair — and a viewer at −y on its right, where the
  // artwork is drawn as stored.
  assert.equal(at(90).assetId, 'view6');
  assert.equal(at(90).flip, true, 'the left side is the mirrored member of the pair');
  assert.equal(at(270).assetId, 'view2');
  assert.equal(at(270).flip, false, 'the right side is the stored member');
  // The index runs in 45-degree steps, so a viewer a degree either side of a boundary is still the
  // same view and the one past it is the next.
  assert.equal(at(89).assetId, at(91).assetId);
  // The step boundaries sit at 22.5° + 45°k, so 112 is the last degree of one view and 113 the
  // first of the next.
  assert.equal(at(112).assetId, 'view6');
  assert.equal(at(113).assetId, 'view5');
  assert.equal(at(134).assetId, 'view5');
  assert.equal(at(158).assetId, 'view4');
});
