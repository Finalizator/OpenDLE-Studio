// Round-eight regressions: engine-wide bugs found and fixed in the fifth hunt.
//
// Each case is the smallest fixture that reaches the public path the bug lived on, and each failed
// against the code before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, removeEntities, removeEntity, validateProject } from '../shared/project.js';
import { dragSelection } from '../shared/scene-edit.js';
import { entityReferences, stripEntityReferences } from '../shared/references.js';
import { applyTool } from '../server/tools.js';
import { parseDehacked, dehackedChanges } from '../shared/dehacked.js';
import { parseLanguage, resolveString } from '../shared/language.js';
import { importWadMap, readWad } from '../shared/wad.js';
import { bundleModel, validateModelDocument, encodeGLB } from '../shared/gltf.js';
import { createTerrainSurface } from '../shared/terrain-surface.js';
import { createBoxBrush, mergeBrushes, brushBounds, facesOf, facePlane, facePolygon, editBrushMesh, moveBrushFaces, brushVertices } from '../shared/brushes.js';
import { brushFaceRecord } from '../shared/brush-batch.js';
import { stripAddonCommands } from '../shared/addons.js';
import { exportNodeFile, parseNodeFile, planNodeFileInstall } from '../shared/node-file.js';
import { inspectPackage } from '../server/packages.js';

test('assets_query can ask for a picture, and for the kind an asset really has', () => {
  // The filter offered `image` and `scene` and neither is an asset kind: assets are stored as
  // texture/flat/sky/sprite/weapon/sound/music/video/font/model, so asking the project for its
  // artwork answered "0 records" and there was no way to ask for a texture or a sprite at all.
  const project = createProject();
  project.assets = [
    { id: 'asset_wall', name: 'BROWN1', kind: 'texture', format: 'png', width: 64, height: 64, src: 'data:image/png;base64,AAAA' },
    { id: 'asset_flat', name: 'FLOOR1', kind: 'flat', format: 'png', width: 64, height: 64, src: 'data:image/png;base64,AAAA' },
    { id: 'asset_imp', name: 'TROOA1', kind: 'sprite', format: 'png', width: 24, height: 24, src: 'data:image/png;base64,AAAA' },
    { id: 'asset_shot', name: 'DSPISTOL', kind: 'sound', src: 'data:audio/wav;base64,AAAA' },
  ];
  const kinds = kind => applyTool(project, 'assets_query', { kind, limit: 60 }).report;
  assert.equal(kinds('all').total, 4);
  assert.deepEqual(kinds('image').records.map(record => record.name).sort(), ['BROWN1', 'FLOOR1', 'TROOA1']);
  assert.deepEqual(kinds('texture').records.map(record => record.name), ['BROWN1']);
  assert.deepEqual(kinds('sprite').records.map(record => record.name), ['TROOA1']);
  assert.equal(kinds('sound').total, 1);
  // A vocabulary entry that can never match is how the filter went wrong the first time.
  assert.throws(() => applyTool(project, 'assets_query', { kind: 'scene' }));
});

test('a DEHACKED par time lands in the par table, not in the strings', () => {
  // `[PARS]` is `par <level> = <minutes>`. It was caught by the `[STRINGS]` branch (which also
  // takes `=`) and stored as a string named "par 1", so every par time a patch carried was lost
  // from the par table and the project's strings gained a junk key.
  const patch = parseDehacked([
    'Patch File for DeHackEd v3.0', 'Doom version = 21', 'Patch format = 6', '',
    '[PARS]', 'par 1 = 45', 'par 7 = 120', '',
    '[STRINGS]', 'GOTARMOR = picked up the armour.',
  ].join('\n'));
  assert.deepEqual(patch.par, { 1: 45, 7: 120 });
  assert.deepEqual(patch.strings, { GOTARMOR: 'picked up the armour.' });
  assert.deepEqual(patch.warnings, []);
  assert.deepEqual(dehackedChanges(patch).par, { 1: 45, 7: 120 }, 'and it reaches the change set the importer applies');
});

// A dropped file whose package path differs from its bare name, the way a folder drop delivers it.
function droppedFile(path, data) {
  const file = new File([data], path.split('/').pop());
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

function gltfWithExternalBuffer(uri) {
  const bytes = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }],
    bufferViews: [{ buffer: 0, byteLength: bytes.byteLength }],
    buffers: [{ byteLength: bytes.byteLength, uri }],
  };
  return { doc, data: new Uint8Array(bytes.buffer) };
}

test('a glTF finds its .bin when the exporter spelled the case differently', async () => {
  // Every other name the importer resolves ignores case; a texture pack that ships
  // `models/data/mesh.bin` for `Data/Mesh.BIN` used to fail as "Select the exact dependency".
  const { doc, data } = gltfWithExternalBuffer('Data/Mesh.BIN');
  const source = droppedFile('Models/Thing.gltf', JSON.stringify(doc));
  const result = await bundleModel(source, [source, droppedFile('models/data/mesh.bin', data)], 'asset_thing');
  assert.equal(result.asset.format, 'gltf');
  const bundled = JSON.parse(Buffer.from(result.asset.src.split(',')[1], 'base64').toString('utf8'));
  assert.match(bundled.buffers[0].uri, /^data:application\/octet-stream;base64,/, 'the buffer is embedded');
  assert.equal(result.warnings.filter(message => /dependency/i.test(message)).length, 0);
});

test('a glTF scene naming a node that does not exist is reported, not handed to the loader', () => {
  const { doc } = gltfWithExternalBuffer('Data/Mesh.BIN');
  doc.scenes[0].nodes.push(7);
  assert.throws(() => validateModelDocument(doc, 0), /scene references an invalid node/);
});

test('a joint anchor travels with the objects it holds when they are moved in the layout', () => {
  const project = createProject();
  project.map.entities = [
    { id: 'ent_a', type: 'decoration', name: 'A', x: 0, y: 0, angle: 0 },
    { id: 'ent_b', type: 'decoration', name: 'B', x: 64, y: 0, angle: 0 },
    { id: 'ent_player', type: 'player', name: 'P', x: 128, y: 0, angle: 0 },
  ];
  project.map.joints = [{ id: 'joint_1', name: 'Weld', type: 'fixed', a: 'ent_a', b: 'ent_b', anchor: { x: 32, y: 0, z: 0 } }];
  const baseline = structuredClone(project);
  dragSelection(project, baseline, { kind: 'entity', id: 'ent_a', group: ['ent_a', 'ent_b'] }, 'move', { x: 128, y: 32 }, 0);
  // An anchor is an absolute map coordinate: left where it was, physics built the weld at the
  // place the objects had left and pulled them back on the first step.
  assert.deepEqual(project.map.joints[0].anchor, { x: 160, y: 32, z: 0 });
  // The drag re-runs per frame on a draft that already holds the previous shift.
  dragSelection(project, baseline, { kind: 'entity', id: 'ent_a', group: ['ent_a', 'ent_b'] }, 'move', { x: 128, y: 32 }, 0);
  assert.deepEqual(project.map.joints[0].anchor, { x: 160, y: 32, z: 0 }, 'repeating the drag does not compound');
});

test('a joint follows only when every object it holds moved', () => {
  const project = createProject();
  project.map.entities = [
    { id: 'ent_door', type: 'decoration', name: 'Door', x: 0, y: 0, angle: 0 },
    { id: 'ent_frame', type: 'decoration', name: 'Frame', x: 64, y: 0, angle: 0 },
    { id: 'ent_player', type: 'player', name: 'P', x: 128, y: 0, angle: 0 },
  ];
  project.map.joints = [
    // A world pin travels with its object, the same rule a scene transform follows.
    { id: 'joint_hinge', name: 'Hinge', type: 'revolute', a: 'ent_door', b: null, anchor: { x: 8, y: 0, z: 0 } },
    // A weld to an object that stays behind holds them together, so the anchor stays too.
    { id: 'joint_weld', name: 'Weld', type: 'fixed', a: 'ent_door', b: 'ent_frame', anchor: { x: 32, y: 0, z: 0 } },
  ];
  const baseline = structuredClone(project);
  dragSelection(project, baseline, { kind: 'entity', id: 'ent_door' }, 'move', { x: 64, y: 0 }, 0);
  assert.deepEqual(project.map.joints.find(joint => joint.id === 'joint_hinge').anchor, { x: 72, y: 0, z: 0 });
  assert.deepEqual(project.map.joints.find(joint => joint.id === 'joint_weld').anchor, { x: 32, y: 0, z: 0 });
});

test('an object named by a camera or a target field counts as referenced', () => {
  const project = createProject();
  project.map.entities = [
    { id: 'ent_lift', type: 'decoration', name: 'Big Lift', x: 0, y: 0, angle: 0 },
    { id: 'ent_cam', type: 'camera', name: 'Cam', x: 64, y: 0, angle: 0, cameraFollow: 'Big Lift' },
    { id: 'ent_imp', type: 'enemy', name: 'Imp', x: 96, y: 0, angle: 0, targetId: 'ent_lift' },
    { id: 'ent_player', type: 'player', name: 'P', x: 128, y: 0, angle: 0 },
  ];
  // Both spellings resolve at runtime — `cameraFollow` as an id or a name, `followCamera.target`
  // as either — so a guard that compared ids alone saw nothing and let the object go.
  const sources = entityReferences(project, 'ent_lift').map(reference => reference.source);
  assert.deepEqual(sources.sort(), ['object', 'object']);
  assert.throws(() => removeEntity(project, 'ent_lift'), /Cam, Imp/);
  stripEntityReferences(project, ['ent_lift']);
  removeEntity(project, 'ent_lift');
  assert.equal(project.map.entities.find(entity => entity.id === 'ent_cam').cameraFollow, undefined);
  assert.equal(project.map.entities.find(entity => entity.id === 'ent_imp').targetId, undefined);
});

test('a camera following an object by name is rewritten when the object is replaced', () => {
  const project = createProject();
  // The starter events name a pickup this fixture does not have, so they are not the subject.
  project.events = [];
  project.map.entities = [
    { id: 'ent_lift', type: 'decoration', name: 'Big Lift', x: 0, y: 0, angle: 0 },
    { id: 'ent_cam', type: 'camera', name: 'Cam', x: 64, y: 0, angle: 0, cameraFollow: 'Big Lift' },
    { id: 'ent_player', type: 'player', name: 'P', x: 128, y: 0, angle: 0 },
  ];
  removeEntities(project, ['ent_lift'], { keepReferences: true });
  const camera = project.map.entities.find(entity => entity.id === 'ent_cam');
  assert.notEqual(camera.cameraFollow, 'Big Lift');
  assert.ok(project.map.entities.some(entity => entity.id === camera.cameraFollow), 'it follows the stand-in');
  validateProject(project);
});

test('a light-carrying object keeps its light in the stand-in, so a light rule still commits', () => {
  const project = createProject();
  const light = { color: '#ffffff', intensity: 1, radius: 200 };
  project.eventSheets = [{ id: 'sheet_1', name: 'Sheet', section: 'game', phase: 'beforePhysics', enabled: true }];
  project.map.entities = [
    { id: 'ent_lamp', type: 'light', name: 'Lamp', x: 0, y: 0, angle: 0, light },
    { id: 'ent_player', type: 'player', name: 'P', x: 128, y: 0, angle: 0 },
  ];
  project.events = [{ id: 'ev_1', name: 'Dim', sheetId: 'sheet_1', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'setLight', entityId: 'ent_lamp', entityIds: ['ent_lamp'], intensity: 2 }] }];
  validateProject(project);
  // The stand-in takes the rule's target, and validation refuses a light command whose object has
  // no light: dropping the component made "replace, keep rules" impossible to commit.
  removeEntities(project, ['ent_lamp'], { keepReferences: true });
  validateProject(project);
  assert.deepEqual(project.map.entities.find(entity => entity.type === 'light').light, light);
});

test('deleting one of two grouped objects leaves no one-member group behind', () => {
  const project = createProject();
  project.map.entityGroups = [{ id: 'group_1', name: 'Pair', kind: 'objects' }];
  project.map.entities = [
    { id: 'ent_a', type: 'decoration', name: 'A', x: 0, y: 0, angle: 0, groupId: 'group_1' },
    { id: 'ent_b', type: 'decoration', name: 'B', x: 32, y: 0, angle: 0, groupId: 'group_1' },
    { id: 'ent_player', type: 'player', name: 'P', x: 128, y: 0, angle: 0 },
  ];
  removeEntity(project, 'ent_a');
  // `pruneGroups` needs two members for a plain group; the copy inside `removeEntity` kept it at
  // one and left the survivor naming a group that no longer existed.
  assert.deepEqual(project.map.entityGroups, []);
  assert.equal(project.map.entities.find(entity => entity.id === 'ent_b').groupId, undefined);
});

/** A one-sector UDMF map, so an import can be run end to end. */
function minimalWad(lumps = []) {
  const text = `namespace="doom";
vertex { x=-128; y=-128; } vertex { x=128; y=-128; } vertex { x=128; y=128; } vertex { x=-128; y=128; }
sector { texturefloor="-"; textureceiling="-"; }
sidedef { sector=0; texturemiddle="-"; }
linedef { v1=0; v2=1; sidefront=0; }
linedef { v1=1; v2=2; sidefront=0; }
linedef { v1=2; v2=3; sidefront=0; }
linedef { v1=3; v2=0; sidefront=0; }
thing { x=0; y=0; type=1; }
`;
  const entries = [['CUSTOM', Buffer.alloc(0)], ['TEXTMAP', Buffer.from(text)], ['ENDMAP', Buffer.alloc(0)],
    ...lumps, ['PLAYPAL', Buffer.alloc(768, 100)]];
  const directory = 12 + entries.reduce((sum, [, data]) => sum + data.length, 0);
  const bytes = Buffer.alloc(directory + entries.length * 16);
  bytes.write('PWAD'); bytes.writeUInt32LE(entries.length, 4); bytes.writeUInt32LE(directory, 8);
  let offset = 12;
  entries.forEach(([name, data], index) => {
    data.copy(bytes, offset);
    const entry = directory + index * 16;
    bytes.writeUInt32LE(offset, entry); bytes.writeUInt32LE(data.length, entry + 4);
    bytes.write(name, entry + 8, 8); offset += data.length;
  });
  return readWad(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

test('the import keeps only the language that speaks for the game', () => {
  // GZDoom loads exactly one language; a package shipping `language.enu` beside `language.deu`
  // means "this game in English and in German". The import path handed `buildStringTable` bare
  // text with no file name, so every file ranked the same and the last one won — a mod whose
  // archive listed the German table last gave an English game a German menu.
  const { project } = importWadMap(minimalWad(), 'CUSTOM', {
    languageSources: [
      { name: 'language.enu', text: 'TXT_YES = "Yes";' },
      { name: 'language.deu', text: 'TXT_YES = "Ja";' },
    ],
  });
  assert.equal(project.strings.TXT_YES, 'Yes');
});

test('a language.csv row filtered to another game does not reach a Doom game', () => {
  const csv = [
    'default,Identifier,Remarks,Filter,enu,deu',
    'Bullets,AMMO_CLIP,ammo,,Bullets,Munition',
    'Mini Zorch Charge,AMMO_CLIP,chex,chex,Bullets,Munition',
    'Which Episode?,MNU_EPISODE,menu,,Which Episode?,Episode',
    'Choose Campaign,MNU_EPISODE,strife,strife,Which Episode?,Episode',
  ].join('\n');
  // The `Filter` column names the games a row belongs to, and the importer has no game identity
  // to match it against: keeping the rows gave a Doom game Strife's and Chex's wording.
  assert.deepEqual(parseLanguage(csv), { AMMO_CLIP: 'Bullets', MNU_EPISODE: 'Which Episode?' });
});

test('a $$alias string resolves through the entry it names', () => {
  // GZDoom's own language.def writes every menu title this way; the reference was not recognised
  // and the row was drawn as the literal text `$$OPTMNU_PLAYER`.
  assert.equal(resolveString({ MNU_PLAYERSETUP: '$$OPTMNU_PLAYER', OPTMNU_PLAYER: 'Player Setup' }, '$MNU_PLAYERSETUP'),
    'Player Setup');
});

test('a DEHACKED [STRINGS] block overrides the language table for what the player reads', () => {
  const dehacked = 'Patch File for DeHackEd v3.0\n\n[STRINGS]\nGOTARMOR = picked up a light armor vest.\n';
  const { project } = importWadMap(minimalWad([['DEHACKED', Buffer.from(dehacked)]]), 'CUSTOM', {
    languageSources: [{ name: 'language.enu', text: 'GOTARMOR = "Picked up the armor.";' }],
  });
  // The merge kept the actor tables and dropped these, and nothing else applied them, so a patch
  // that renames what the player reads changed nothing at all.
  assert.equal(project.strings.GOTARMOR, 'picked up a light armor vest.');
});

test('a DEHACKED [STRINGS] key is the English text to replace, not a keyword', () => {
  // Freedoom 1's patch renames `"No Clipping 1"` and `"No Clipping 2"` this way. Writing those keys
  // into the table as keywords made `validateProject` refuse the import outright ("Invalid language
  // keyword"), so the whole IWAD could not be loaded — the patch substitutes by text, as a `Text`
  // block does.
  const dehacked = 'Patch File for DeHackEd v3.0\n\n[STRINGS]\nNo Clipping 1 = idclip\nNo Clipping 2 = iddt\n';
  const { project } = importWadMap(minimalWad([['DEHACKED', Buffer.from(dehacked)]]), 'CUSTOM', {
    languageSources: [{ name: 'language.enu', text: 'STSTR_NOMSG = "No Clipping 1";' }],
  });
  assert.equal(project.strings.STSTR_NOMSG, 'idclip');
  assert.equal(project.strings['No Clipping 1'], undefined);
  assert.equal(project.strings['No Clipping 2'], undefined);
});

/** A tilted quad as a GLB: flat at model x=0, 40 high at model x=100, spanning depth ±100. */
function hillModelSource() {
  const verts = new Float32Array([0, 0, -100, 100, 40, -100, 100, 40, 100, 0, 0, 100]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const binary = new Uint8Array(verts.byteLength + indices.byteLength);
  binary.set(new Uint8Array(verts.buffer), 0);
  binary.set(new Uint8Array(indices.buffer), verts.byteLength);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, -100], max: [100, 40, 100] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: verts.byteLength },
      { buffer: 0, byteOffset: verts.byteLength, byteLength: indices.byteLength }],
    buffers: [{ byteLength: binary.byteLength }],
  };
  return `data:model/gltf-binary;base64,${Buffer.from(encodeGLB(json, binary)).toString('base64')}`;
}

test('a terrain object\'s walk surface turns the same way as the thing that is drawn', () => {
  const project = {
    assets: [{ id: 'asset_hill', kind: 'model', format: 'glb', src: hillModelSource() }],
    map: { entities: [{ id: 'ent_hill', type: 'decoration', x: 0, y: 0, angle: 90, modelAsset: 'asset_hill', modelScale: 1,
      physics: { body: 'fixed', shape: 'model', modelCollision: 'trimesh' } }] },
  };
  const surface = createTerrainSurface(project, new Map());
  // Both the renderer and the collider express a positive map turn as a negative rotation about the
  // renderer's up axis, so the drawn mesh of an object at angle 90 stands on +y. The height lookup
  // turned map coordinates by the negated angle as well, which mirrored the ground: monsters, hitscan
  // aim and line of sight used the hill behind the drawn one.
  assert.ok(surface.heightAt(0, 50) > 15, `high side is under the drawn hill: ${surface.heightAt(0, 50)}`);
  assert.equal(surface.heightAt(0, -50), null, 'nothing is walkable where nothing is drawn');
});

test('a water top is textured across the face, not along one line', () => {
  const project = { map: { brushes: [], entities: [] }, assets: [] };
  const brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 128, depth: 128, height: 64 });
  brush.water = { color: '#3a6ea5', opacity: 0.6 };
  const index = facesOf(brush).findIndex(face => facePlane(face).normal[2] > 0.5);
  const entry = { points: facePolygon(brush, index), plane: facePlane(facesOf(brush)[index]), index };
  const span = record => {
    const u = [];
    for (let at = 0; at < record.uvs.length; at += 2) u.push(record.uvs[at]);
    return Math.max(...u) - Math.min(...u);
  };
  // The swelled grid works in renderer coordinates while `brushFaceUv` projects in the project's
  // own axes; the point travelled between them unchanged, so a horizontal face took its U from its
  // own height and the whole surface sampled a single line of the texture.
  brush.kind = 'water';
  const water = brushFaceRecord(brush, entry);
  brush.kind = 'solid';
  const flat = brushFaceRecord(brush, entry);
  assert.ok(Math.abs(span(water) - span(flat)) < 1e-6, `water ${span(water)} vs flat ${span(flat)}`);
  assert.ok(span(water) > 1, 'the face is more than one tile across');
});

test('merging brushes refuses a union that is not convex', () => {
  const make = () => ({ map: { brushes: [], entities: [] }, assets: [] });
  // Two boxes sharing a whole face merge: their union is the 200-wide block.
  const flat = make();
  const left = createBoxBrush(flat, { x: 0, y: 0, z: 0, width: 100, depth: 100, height: 100 });
  const right = createBoxBrush(flat, { x: 100, y: 0, z: 0, width: 100, depth: 100, height: 100 });
  assert.equal(brushBounds(mergeBrushes(flat, [left.id, right.id])).width, 200);
  // Two boxes touching along one edge do not: the enclosing block is wall the mapper never drew.
  // The old test compared the candidate's own corners against its own planes, which can never fail.
  const corner = make();
  const north = createBoxBrush(corner, { x: 0, y: 0, z: 0, width: 100, depth: 100, height: 100 });
  const south = createBoxBrush(corner, { x: 100, y: 100, z: 0, width: 100, depth: 100, height: 100 });
  assert.throws(() => mergeBrushes(corner, [north.id, south.id]), /not convex/);
});


test('removing an addon keeps a timeline cue that still has engine actions', () => {
  const project = {
    eventSheets: [{ id: 'sheet_1', name: 'Sheet', section: 'game', phase: 'beforePhysics', enabled: true }],
    events: [{ id: 'rule', name: 'Rule', sheetId: 'sheet_1', enabled: true, once: false,
      condition: { type: 'always' }, actions: [{ type: 'addVariable', variable: 'score', value: 1 }, { type: 'sparkle' }] }],
    timesheets: [{ id: 'sheet_ts', name: 'Cues', cues: [{ id: 'cue_1', name: 'Cue', time: 1,
      actions: [{ type: 'sparkle' }, { type: 'addVariable', variable: 'score', value: 1 }] }] }],
  };
  stripAddonCommands(project, new Set(['sparkle']));
  // A cue has no condition — one is made up for it at run time — so "no condition left" was true
  // before anything was stripped and the whole cue went, engine action and all.
  assert.deepEqual(project.timesheets[0].cues.map(cue => cue.actions.map(action => action.type)), [['addVariable']]);
  assert.deepEqual(project.events[0].actions.map(action => action.type), ['addVariable']);
});

test('a directional sprite exports with every rotation view, and a clashing view is remapped', () => {
  const views = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map(n => ({
    id: `asset_view_${n}`, kind: 'sprite', name: n, format: 'png', width: 32, height: 32,
    src: `data:image/png;base64,AAAA${n}`,
  }));
  const parent = { id: 'asset_dir', kind: 'sprite', name: 'TROO', format: 'png', width: 32, height: 32,
    src: 'data:image/png;base64,ZZZZ', rotations: views.map((view, index) => ({ assetId: view.id, flip: index % 2 === 0 })) };
  const scene = { entities: [
    { id: 'ent_imp', type: 'enemy', name: 'Imp', x: 0, y: 0, angle: 0, spriteAsset: 'asset_dir' },
    { id: 'ent_p', type: 'player', name: 'P', x: 64, y: 0, angle: 0 },
  ], joints: [], events: [] };
  // The eight views are reachable only through `rotations`, so carrying the named asset alone wrote
  // a file the importer refuses with "Sprite rotation references an unknown asset".
  const document = exportNodeFile(scene, 'ent_imp', { assets: [parent, ...views], includeEvents: false });
  assert.equal(document.assets.length, 9);
  const parsed = parseNodeFile(JSON.stringify(document));
  assert.equal(parsed.warnings.length, 0);
  // A destination holding different artwork under a view id gets a fresh one, and the parent follows.
  const plan = planNodeFileInstall(document, { assets: [{ ...views[0], src: 'data:image/png;base64,OTHER' }] });
  const installed = plan.addAssets.find(asset => asset.id === 'asset_dir');
  assert.equal(installed.rotations[0].assetId, plan.assetRemap.get('asset_view_a1'));
  assert.equal(installed.rotations[1].assetId, 'asset_view_a2');
});

test('exporting a node with more rules than a file holds refuses instead of writing an unreadable file', () => {
  const events = Array.from({ length: 300 }, (_, index) => ({
    id: `ev_${index}`, name: `Rule ${index}`, sheetId: 'sheet_1', ownerId: 'ent_a', enabled: true, once: false,
    condition: { type: 'always' }, actions: [{ type: 'addVariable', variable: `v${index}`, value: 1 }],
  }));
  const scene = { entities: [{ id: 'ent_a', type: 'decoration', name: 'A', x: 0, y: 0, angle: 0 },
    { id: 'ent_p', type: 'player', name: 'P', x: 64, y: 0, angle: 0 }], joints: [], events,
    eventSheets: [{ id: 'sheet_1', name: 'Sheet', section: 'game', phase: 'beforePhysics', enabled: true }] };
  // A layout allows thousands of rules; the file's own ceiling is 256, so writing it meant handing
  // the user a file that cannot be opened — after it was already on disk.
  assert.throws(() => exportNodeFile(scene, 'ent_a', {}), /holds at most 256/);
});

test('inspecting a package survives a map WAD the archive reader could not decompress', () => {
  function buildWad(lumps) {
    const directory = 12 + lumps.reduce((sum, [, data]) => sum + data.length, 0);
    const bytes = Buffer.alloc(directory + lumps.length * 16);
    bytes.write('PWAD'); bytes.writeUInt32LE(lumps.length, 4); bytes.writeUInt32LE(directory, 8);
    let offset = 12;
    lumps.forEach(([name, data], index) => {
      data.copy(bytes, offset);
      const entry = directory + index * 16;
      bytes.writeUInt32LE(offset, entry); bytes.writeUInt32LE(data.length, entry + 4);
      bytes.write(name, entry + 8, 8); offset += data.length;
    });
    return bytes;
  }
  const empty = Buffer.alloc(0);
  const map = buildWad([['MAP01', empty], ['THINGS', Buffer.alloc(10)], ['LINEDEFS', empty], ['SIDEDEFS', empty],
    ['VERTEXES', Buffer.alloc(8)], ['SEGS', empty], ['SSECTORS', empty], ['NODES', empty],
    ['SECTORS', Buffer.alloc(26)], ['REJECT', empty], ['BLOCKMAP', Buffer.alloc(8)]]);
  const files = new Map([
    ['maps/map01.wad', { size: map.length, data: map }],
    // What the reader leaves for an LZMA entry: a name and a size, no bytes.
    ['maps/map02.wad', { size: 100 }],
  ]);
  files.skippedEntries = ['maps/map02.wad (compression method 14)'];
  const inspection = inspectPackage(files);
  assert.deepEqual(inspection.maps.map(item => item.id), ['maps/map01.wad#MAP01']);
  assert.ok(inspection.warnings.some(text => /skipped/.test(text)), 'the skip is still reported');
});

test('moving two faces of a surface-mesh brush moves the shared corner with both of them', () => {
  const project = { map: { brushes: [], entities: [] }, assets: [] };
  const brush = createBoxBrush(project, { x: 0, y: 0, z: 0, width: 100, depth: 100, height: 100 });
  const top = brush.faces.findIndex(face => facePlane(face).normal[2] > 0.5);
  // A mesh brush is what any knife/inset/create-face edit leaves behind.
  editBrushMesh(project, brush.id, 'inset', top, 0.2);
  const indexOf = name => brush.faces.findIndex(face => facePlane(face).normal.map(value => Math.round(value)).join(',') === name);
  moveBrushFaces(project, [{ brushId: brush.id, faceIndex: indexOf('1,0,0') }, { brushId: brush.id, faceIndex: indexOf('0,1,0') }], 10);
  // A corner where both faces meet lies on both pushed planes, so it moves by both normals. Halving
  // it moved the corner half as far as the faces and turned both into slanted planes — the same
  // command on the same brush stored as planes gave the box, and the result depended on whether the
  // brush had ever been edited.
  const corners = brushVertices(project.map.brushes[0]).map(point => point.map(value => Math.round(value)));
  assert.ok(corners.some(([x, y]) => x === 110 && y === 110), `the shared corner reaches both planes: ${JSON.stringify(corners)}`);
  assert.ok(!corners.some(([x, y]) => x === 105 && y === 105), 'no corner is left between the two planes');
});
