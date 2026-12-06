import test from 'node:test';
import assert from 'node:assert/strict';
import { objToGlb, parseObj } from '../shared/obj-model.js';
import { parseModelDefs, modelForFrame } from '../shared/modeldef.js';
import { importModelDefs, actorModelFor } from '../shared/model-import.js';
import { runActorFunction, actorFunctionSource } from '../shared/actor-functions.js';
import { readModel, validateModelDocument } from '../shared/gltf.js';
import { parseActorDefinitions } from '../shared/zscript.js';
import { compileActorRecord } from '../shared/actors.js';

// Lullaby's own definitions, verbatim: a star disc modelled in map units with Z up, spun a
// half degree per tic around Z, and an actor whose Spawn frame calls its own `Rotate`.
const MODELDEF = `Model RotStar
{
	Model 0 "RotStar.obj"
	USEACTORPITCH
	USEACTORROLL
	ROTATING
	RollOffset 90
	Rotation-Vector 0 0 1
	Rotation-Speed 0.5
	FrameIndex PLAY A 0 0
}`;

const OBJ = `v -10 -10 0
v 10 -10 0
v 10 10 0
v -10 10 0
v -10 -10 4
v 10 -10 4
vt 0 0
vt 1 0
vt 1 1
vt 0 1
vn 0 0 1
f 1/1/1 2/2/1 3/3/1 4/4/1
f 5/1/1 6/2/1 2/3/1 1/4/1`;

test('an OBJ becomes a GLB the renderer can load', () => {
  const parsed = parseObj(OBJ);
  assert.equal(parsed.positions.length, 6, 'six vertices were read');
  assert.equal(parsed.groups[0].corners.length, 12, 'two quads fan into four triangles');
  const glb = objToGlb(OBJ, { name: 'test' });
  const { json, binary } = readModel(glb, 'glb');
  validateModelDocument(json, binary.length);
  assert.equal(json.asset.version, '2.0');
  assert.equal(json.accessors[json.accessors.length - 1].count, 12, 'four triangles of three indices');
  // The engine's world order is (x, z, y): a model 20 wide in x, 20 deep in z, 4 tall in y
  // must arrive 4 units tall.
  const [minX, minY, minZ] = json.accessors[0].min;
  const [maxX, maxY, maxZ] = json.accessors[0].max;
  assert.equal(maxY - minY, 4, 'the model is four units tall after the axis swap');
  assert.equal(maxX - minX, 20);
  assert.equal(maxZ - minZ, 20);
});

test('OBJ inline comments do not discard valid faces or rename their materials', () => {
  const text = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl STONE # material label\nf -3 -2 -1 # triangle';
  const parsed = parseObj(text);
  assert.equal(parsed.badFaces, 0);
  assert.equal(parsed.groups[0].material, 'STONE');
  assert.equal(parsed.groups[0].corners.length, 3);
  const textures = new Map([['STONE', { src: 'data:image/png;base64,AAAA' }]]);
  const { json, binary } = readModel(objToGlb(text, { textures }), 'glb');
  validateModelDocument(json, binary.length);
  assert.equal(json.materials[0].name, 'STONE');
});

test('an OBJ that gives only some faces a normal derives one for the rest', () => {
  // A corner written without a `vn` was stored as (0,0,0), so a group that mixed the two lit the
  // un-normalled triangles as if they faced nowhere — black shading on a model the author had
  // modelled correctly, merely with one face lacking a normal.
  const text = ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 2 0 0', 'v 3 0 0', 'v 2 1 0',
    'vn 0 0 1', 'f 1//1 2//1 3//1', 'f 4 5 6'].join('\n');
  const { json, binary } = readModel(objToGlb(text, { name: 'mixed' }), 'glb');
  const primitive = json.meshes[0].primitives[0];
  const accessor = json.accessors[primitive.attributes.NORMAL];
  assert.ok(accessor, 'the group keeps its normal attribute');
  const view = json.bufferViews[accessor.bufferView], base = view.byteOffset || 0;
  const floats = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  for (let index = 0; index < accessor.count; index++) {
    const at = base + index * 12;
    const normal = [floats.getFloat32(at, true), floats.getFloat32(at + 4, true), floats.getFloat32(at + 8, true)];
    assert.ok(Math.hypot(...normal) > .9, `vertex ${index} has a unit normal, not a zero one`);
  }
});

test('OBJ rejects invalid face indices as complete faces instead of stitching unrelated triangles', () => {
  const vertices = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\n';
  for (const face of ['f 1 99 2', 'f 1 2.5 3', 'f 1 0 3', 'f 1 -99 3',
    'f 1/2 2/1 3/1', 'f 1//2 2//1 3//1', 'f 1 2']) {
    const text = vertices + face + '\nf 1 2 3';
    const parsed = parseObj(text);
    assert.equal(parsed.badFaces, 1, face);
    assert.equal(parsed.groups[0].corners.length, 3, 'only the separate valid triangle remains');
    assert.throws(() => objToGlb(text, { name: 'Broken mesh' }), /Broken mesh.*invalid face/, face);
  }
});

test('OBJ non-finite vertex data is reported instead of producing non-finite GLB positions', () => {
  for (const vertex of ['v Infinity 0 0', 'v NaN 0 0', 'v nope 0 0', 'v 1e100 0 0']) {
    assert.throws(() => objToGlb(`${vertex}\nv 1 0 0\nv 0 1 0\nf 1 2 3`, { name: 'Broken mesh' }),
      /vertex|coordinate/i, vertex);
  }
});

test('a malformed OBJ is reported by MODELDEF import without installing a corrupt model asset', () => {
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }] }, warnings = [];
  const text = OBJ + '\nf 1 999 2';
  importModelDefs(project, { sources: [MODELDEF], files: new Map([['rotstar.obj', { data: Buffer.from(text) }]]), warnings });
  assert.equal(project.assets.length, 0);
  assert.equal(project.actors[0].model, undefined);
  assert.match(warnings.join(' '), /RotStar.*invalid face/);
});

test('MODELDEF resolves a full mesh path before considering earlier basename matches', () => {
  const text = MODELDEF.replace('RotStar.obj', 'models/props/RotStar.obj');
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }] }, warnings = [];
  const files = new Map([
    ['models/other/rotstar.obj', { data: Buffer.from(OBJ.replace('v -10 -10 0', 'v -90 -10 0')) }],
    ['models/props/rotstar.obj', { data: Buffer.from(OBJ) }],
  ]);
  importModelDefs(project, { sources: [text], files, warnings });
  const { json } = readModel(Buffer.from(project.assets[0].src.split(',')[1], 'base64'), 'glb');
  assert.equal(json.accessors[0].min[0], -10, 'the exact declared path wins regardless of package entry order');
  assert.deepEqual(warnings, []);
});

test('MODELDEF never reuses a different mesh just because its file name matches', () => {
  const sources = [MODELDEF.replace('RotStar.obj', 'props/RotStar.obj'),
    MODELDEF.replace('Model RotStar', 'Model OtherStar').replace('RotStar.obj', 'other/RotStar.obj')];
  const project = { assets: [], actors: [{ id: 'rotstar', name: 'RotStar' }, { id: 'otherstar', name: 'OtherStar' }] };
  const files = new Map([
    ['props/rotstar.obj', { data: Buffer.from(OBJ) }],
    ['other/rotstar.obj', { data: Buffer.from(OBJ.replace('v -10 -10 0', 'v -90 -10 0')) }],
  ]);
  importModelDefs(project, { sources, files });
  assert.equal(project.assets.length, 2);
  assert.notEqual(project.actors[0].model.frames[0].assetId, project.actors[1].model.frames[0].assetId);
  const { json } = readModel(Buffer.from(project.assets[1].src.split(',')[1], 'base64'), 'glb');
  assert.equal(json.accessors[0].min[0], -90);
});

test('MODELDEF reports ambiguous fallback paths instead of choosing a mesh by package order', () => {
  const project = { assets: [], actors: [{ id: 'rotstar', name: 'RotStar' }] }, warnings = [];
  const files = new Map([
    ['a/rotstar.obj', { data: Buffer.from(OBJ) }],
    ['b/rotstar.obj', { data: Buffer.from(OBJ.replace('v -10 -10 0', 'v -90 -10 0')) }],
  ]);
  importModelDefs(project, { sources: [MODELDEF], files, warnings });
  assert.equal(project.assets.length, 0);
  assert.match(warnings.join(' '), /ambiguous/i);
});

test('MODELDEF keeps unambiguous legacy path fallbacks and reuses an identical converted model', () => {
  for (const [declared, stored] of [['RotStar.obj', 'models/rotstar.obj'],
    ['props\\RotStar.obj', 'models/props/rotstar.obj']]) {
    const project = { assets: [], actors: [{ id: 'rotstar', name: 'RotStar' }] }, warnings = [];
    const sources = [MODELDEF.replace('RotStar.obj', declared)];
    const files = new Map([[stored, { data: Buffer.from(OBJ) }]]);
    importModelDefs(project, { sources, files, warnings });
    const assetId = project.actors[0].model.frames[0].assetId;
    importModelDefs(project, { sources, files, warnings });
    assert.equal(project.assets.length, 1, 'reimporting the same model never duplicates its asset');
    assert.equal(project.actors[0].model.frames[0].assetId, assetId);
    assert.deepEqual(warnings, []);
  }
});

test('OBJ valid negative texture and normal indices preserve triangle order and finite geometry', () => {
  const text = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0\nvt 1 0\nvt 0 1\nvn 0 0 1\nf -3/-3/-1 -2/-2/-1 -1/-1/-1';
  const { json, binary } = readModel(objToGlb(text), 'glb');
  validateModelDocument(json, binary.length);
  const primitive = json.meshes[0].primitives[0];
  const indices = json.accessors[primitive.indices], view = json.bufferViews[indices.bufferView];
  const data = new DataView(binary.buffer, binary.byteOffset + view.byteOffset, view.byteLength);
  assert.deepEqual(Array.from({ length: indices.count }, (_, index) => data.getUint32(index * 4, true)), [0, 2, 1]);
  assert.equal(json.accessors[primitive.attributes.TEXCOORD_0].count, 3);
  assert.equal(json.accessors[primitive.attributes.NORMAL].count, 3);
});

test('MODELDEF keeps the model, the frame and the way it turns', () => {
  const [definition] = parseModelDefs([MODELDEF]);
  assert.equal(definition.name, 'RotStar');
  assert.deepEqual(definition.models, [{ index: 0, file: 'RotStar.obj' }]);
  assert.equal(definition.rotating, true);
  assert.deepEqual(definition.rotationVector, [0, 0, 1]);
  assert.equal(definition.rotationSpeed, 0.5, 'half a degree per tic');
  assert.equal(definition.rollOffset, 90);
  assert.equal(definition.useActorPitch, true);
  assert.equal(modelForFrame(definition, 'PLAY', 'A')?.file, 'RotStar.obj');
  assert.equal(modelForFrame(definition, 'PLAY', 'B'), null, 'a frame the block does not name has no model');
});

test('MODELDEF is a token stream: several keywords on one line all apply, and [ \\ ] are frames', () => {
  // A MODELDEF is not line-based, so `Model 0 "star.obj" Rotating` on one line is two statements.
  // Reading the block line by line took the rest of the line as the mesh's arguments, so `Rotating`
  // and everything after it was dropped and the model stood still.
  const [oneLine] = parseModelDefs(['Model RotStar { Model 0 "star.obj" Rotating Rotation-Vector 0 0 1 ' +
    'Rotation-Speed 0.5 FrameIndex PLAY AB 0 0 }']);
  assert.deepEqual(oneLine.models, [{ index: 0, file: 'star.obj' }]);
  assert.equal(oneLine.rotating, true);
  assert.deepEqual(oneLine.rotationVector, [0, 0, 1]);
  assert.equal(oneLine.rotationSpeed, 0.5);
  assert.deepEqual(oneLine.frames.map(frame => frame.letter), ['A', 'B']);
  // Doom's frame letters run `A`-`Z` and then `[`, `\` and `]` (frames 26-28 of `r_defs.h`); the
  // alphabet was `A`-`Z` only, so a model on one of those three frames never showed.
  const [brackets] = parseModelDefs(['Model Bracket { Model 0 "brackets.obj" FrameIndex HEAD [\\] 0 0 }']);
  assert.deepEqual(brackets.frames.map(frame => frame.letter), ['[', '\\', ']']);
  assert.equal(modelForFrame(brackets, 'HEAD', ']').file, 'brackets.obj');
});

test('MODELDEF attaches a model asset to the actor of the same name', () => {
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }], warnings: [] };
  const files = new Map([['rotstar.obj', { size: OBJ.length, data: Buffer.from(OBJ, 'latin1') }]]);
  const applied = importModelDefs(project, { sources: [MODELDEF], files });
  assert.equal(applied.length, 1);
  const [asset] = project.assets;
  assert.equal(asset.kind, 'model');
  assert.equal(asset.format, 'glb');
  const stored = readModel(Buffer.from(asset.src.split(',')[1], 'base64'), 'glb');
  validateModelDocument(stored.json, stored.binary.length);
  const actor = project.actors[0];
  assert.equal(actor.model.frames[0].assetId, asset.id);
  // GZDoom's Z axis is the engine's world Y, so the spin axis goes through the same swap.
  assert.deepEqual(actor.model.rotationVector, [0, 1, 0]);
  assert.equal(actorModelFor(actor, 'PLAY', 'A'), asset.id);
  assert.equal(actorModelFor(actor, 'PLAY', 'B'), null);
});

test('a model the package does not carry is reported, not guessed', () => {
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }] };
  const warnings = [];
  const applied = importModelDefs(project, { sources: [MODELDEF], files: new Map(), warnings });
  assert.equal(applied.length, 0);
  assert.equal(project.assets.length, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /RotStar\.obj is not in the package/);
});

test("a state function runs the mod's own code", () => {
  const star = { angle: 10 };
  assert.deepEqual(runActorFunction(star, 'angle += 1;'), { ran: true, unsupported: null });
  assert.equal(star.angle, 11);
  runActorFunction(star, 'self.angle = 400');
  assert.equal(star.angle, 40, 'angles wrap into 0..360');
  assert.equal(runActorFunction(star, 'angle = angle + 1').ran, true);
  assert.equal(star.angle, 41);
  const unsupported = runActorFunction(star, 'while (angle < 90) { angle += 1; }');
  assert.equal(unsupported.ran, false);
  assert.match(unsupported.unsupported, /while \(angle/);
  assert.equal(star.angle, 41, 'nothing is applied when a statement cannot be run');
  assert.equal(actorFunctionSource({ functions: [{ name: 'Rotate', source: 'angle += 1;' }] }, 'rotate'), 'angle += 1;');
  assert.equal(actorFunctionSource({ functions: [] }, 'Rotate'), null);
});

test('a state function keeps its own variables, adds up and chooses a branch', () => {
  const star = { angle: 0, health: 100 };
  const spun = runActorFunction(star, 'int step = 2; int turns = 3; angle += step * turns; angle -= 1 % 2;');
  assert.deepEqual(spun, { ran: true, unsupported: null });
  assert.equal(star.angle, 5, 'locals and arithmetic run before the field is written');
  runActorFunction(star, 'if (health < 50) { angle += 100; } else { angle += 10; }');
  assert.equal(star.angle, 15, 'the else branch is the one taken');
  runActorFunction(star, 'health -= 60; if (health < 50) angle += 1;');
  assert.equal(star.health, 40);
  assert.equal(star.angle, 16, 'a branch without braces still runs its one statement');
  // A local named like a field shadows it, so a counter called `health` cannot hurt the actor.
  const wary = { angle: 0, health: 100 };
  runActorFunction(wary, 'int health = 5; health += 1;');
  assert.equal(wary.health, 100);
});

test('a state function calls the engine actions the frame could have called', () => {
  const calls = [];
  const entity = { angle: 0 };
  const result = runActorFunction(entity, 'A_PlaySound("star/hum"); A_SetAngle(90, 0);', (name, args) => calls.push([name, args]));
  assert.deepEqual(result, { ran: true, unsupported: null });
  assert.deepEqual(calls, [['A_PlaySound', ['star/hum']], ['A_SetAngle', [90, 0]]]);
  // A call with no dispatcher is not silently dropped: it is unsupported, so the report says so.
  assert.equal(runActorFunction(entity, 'A_PlaySound("star/hum")').ran, false);
});

test('a ZScript actor keeps its frame action, its loop and its function', () => {
  // `Class` with a capital C is what Lullaby writes; matching only lowercase skipped the
  // whole file, which is why the rotating decorations never turned.
  const text = 'Class RotStar : Actor { Default { Radius 85; Height 16; +NOGRAVITY } ' +
    'States { Spawn: PLAY A 1 Rotate; Loop; } void Rotate() { angle += 1; } }';
  const parsed = parseActorDefinitions([{ name: 'zcript/rotstar.zs', text }]);
  const actors = parsed.actors instanceof Map ? [...parsed.actors.values()] : parsed.actors;
  assert.equal(actors.length, 1, 'the class was found despite the capitalised keyword');
  const record = compileActorRecord(actors[0], { knownActors: new Map() });
  const frames = record.states?.frames ?? record.frames;
  assert.equal(frames[0].duration, 1, 'a one-tic frame, not an infinite picture');
  assert.deepEqual(frames[0].actions.map(action => action.name), ['Rotate']);
  assert.equal(frames[1].kind, 'loop', 'the state loops instead of stopping');
  assert.equal(frames[1].targetIndex, 0);
  assert.equal(record.functions[0].source, 'angle += 1;');
});

test('a MODELDEF Offset and Scale are imported with the model', () => {
  const scaled = MODELDEF.replace('FrameIndex PLAY A 0 0', 'Scale 2 2 2\n\tOffset 0 0 64\n\tFrameIndex PLAY A 0 0');
  const [definition] = parseModelDefs([scaled]);
  assert.deepEqual(definition.scale, [2, 2, 2]);
  assert.deepEqual(definition.offset, [0, 0, 64]);
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }] };
  const files = new Map([['rotstar.obj', { size: OBJ.length, data: Buffer.from(OBJ, 'latin1') }]]);
  importModelDefs(project, { sources: [scaled], files });
  assert.deepEqual(project.actors[0].model.scale, [2, 2, 2]);
  // GZDoom's Z offset is the engine's world Y, through the same swap the mesh went through.
  assert.deepEqual(project.actors[0].model.offset, [0, 64, 0]);
});

test('a MODELDEF that shows no frame installs nothing', () => {
  // The block matches an actor and declares a mesh, but no FrameIndex names it, so no sprite frame
  // can show it. Converting it anyway left a model in the asset library that nothing refers to,
  // while the import reported that nothing had been imported.
  const project = { assets: [], actors: [{ id: 'actor_star', name: 'Star' }] };
  const warnings = [];
  const applied = importModelDefs(project, {
    sources: ['Model Star\n{\n    Model 0 "star.obj"\n    ROTATING\n}\n'],
    files: new Map([['star.obj', { data: Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n') }]]),
    warnings,
  });
  assert.deepEqual(applied, []);
  assert.deepEqual(project.assets, [], 'no unused model asset is left behind');
  assert.equal(project.actors[0].model, undefined);
  // The same block with a frame does import, so the assertion above is not vacuous.
  const framed = { assets: [], actors: [{ id: 'actor_star', name: 'Star' }] };
  const imported = importModelDefs(framed, {
    sources: ['Model Star\n{\n    Model 0 "star.obj"\n    FrameIndex STAR A 0 0\n}\n'],
    files: new Map([['star.obj', { data: Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n') }]]),
  });
  assert.equal(imported.length, 1);
  assert.equal(framed.assets.length, 1);
});

test('a mesh in a frameless block and a framed block imports once, with no dangling asset id', () => {
  // The frameless block converts the mesh and then rolls it back; the framed block has to end up
  // pointing at an asset that actually exists, whether it comes before or after the rollback.
  const mesh = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  const files = () => new Map([['star.obj', { data: Buffer.from(mesh) }]]);
  const frameless = 'Model Star\n{\n    Model 0 "star.obj"\n}\n';
  const framed = 'Model Disc\n{\n    Model 0 "star.obj"\n    FrameIndex DISC A 0 0\n}\n';

  const rolledBackFirst = { assets: [], actors: [{ id: 'a1', name: 'Star' }, { id: 'a2', name: 'Disc' }] };
  const applied = importModelDefs(rolledBackFirst, { sources: [frameless, framed], files: files() });
  assert.equal(applied.length, 1);
  assert.equal(rolledBackFirst.assets.length, 1, 'the rolled-back conversion is not left behind');
  const asset = rolledBackFirst.assets[0];
  assert.equal(rolledBackFirst.actors[0].model, undefined);
  assert.equal(rolledBackFirst.actors[1].model.frames[0].assetId, asset.id, 'the framed block points at the asset that exists');
  assert.equal(applied[0].assetId, asset.id);

  const framedFirst = { assets: [], actors: [{ id: 'a1', name: 'Disc' }, { id: 'a2', name: 'Star' }] };
  importModelDefs(framedFirst, { sources: [framed, frameless], files: files() });
  assert.equal(framedFirst.assets.length, 1, 'a later rollback does not remove an installed asset');
  assert.equal(framedFirst.actors[0].model.frames[0].assetId, framedFirst.assets[0].id);
  assert.equal(framedFirst.actors[1].model, undefined);
});

test('MODELDEF accumulates every block naming the same actor instead of keeping the last', () => {
  const sources = [
    `Model RotStar\n{\n\tModel 0 "a.obj"\n\tROTATING\n\tRotation-Speed 0.5\n\tFrameIndex PLAY A 0 0\n}`,
    `Model RotStar\n{\n\tModel 0 "b.obj"\n\tFrameIndex PLAY B 0 0\n}`,
  ];
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }] };
  importModelDefs(project, {
    sources,
    files: new Map([['a.obj', { data: Buffer.from(OBJ) }], ['b.obj', { data: Buffer.from(OBJ.replace('v -10 -10 0', 'v -90 -10 0')) }]]),
  });
  const model = project.actors[0].model;
  assert.deepEqual(model.frames.map(frame => `${frame.sprite}${frame.letter}`), ['PLAYA', 'PLAYB']);
  assert.equal(model.rotating, true, 'the movement fields of the first block still apply');
  assert.equal(model.rotationSpeed, 0.5);
  assert.notEqual(actorModelFor(project.actors[0], 'PLAY', 'A'), actorModelFor(project.actors[0], 'PLAY', 'B'));
});

test('MODELDEF Path qualifies the mesh name, whichever order the block states them in', () => {
  const text = `Model RotStar\n{\n\tModel 0 "RotStar.obj"\n\tPath "models/props"\n\tFrameIndex PLAY A 0 0\n}`;
  const project = { assets: [], actors: [{ id: 'actor_rotstar', name: 'RotStar' }] }, warnings = [];
  const files = new Map([
    ['models/other/rotstar.obj', { data: Buffer.from(OBJ.replace('v -10 -10 0', 'v -90 -10 0')) }],
    ['models/props/rotstar.obj', { data: Buffer.from(OBJ) }],
  ]);
  importModelDefs(project, { sources: [text], files, warnings });
  assert.deepEqual(warnings, []);
  const { json } = readModel(Buffer.from(project.assets[0].src.split(',')[1], 'base64'), 'glb');
  assert.equal(json.accessors[0].min[0], -10, 'the declared Path wins over the other same-named mesh');
});
