// Engine-wide hunt, round two: each test below failed on the implementation it was written for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import { ACTIONS } from '../shared/actor-runtime.js';
import { executeSpecial } from '../shared/line-specials.js';
import { parseUDMF, udmfRecords } from '../shared/udmf.js';
import { parseDehacked, mergeDehackedPatches } from '../shared/dehacked.js';
import { parseZScript } from '../shared/zscript.js';
import { parseDecorate } from '../shared/decorate.js';
import { importWadMap, readWad } from '../shared/wad.js';

/** A one-pixel PNG, so a fixture asset is a real embedded image. */
function pngAsset(height) {
  const png = new PNG({ width: 1, height: 1 });
  png.data.set([0, 0, 0, 255]);
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
}

/** One square room, its own tag, everything solid around it. */
function room({ floorHeight = 0, ceilingHeight = 128, tag = 1, entities = [] } = {}) {
  const p = createProject();
  p.events = [];
  p.map.vertices = [[-96, -96], [96, -96], [96, 96], [-96, 96]].map(([x, y], i) => ({ id: `v${i}`, x, y }));
  const side = { sectorId: 's', offsetX: 0, offsetY: 0 };
  p.map.walls = [[0, 1], [1, 2], [2, 3], [3, 0]].map(([a, b], i) => ({
    id: `w${i}`, a: `v${a}`, b: `v${b}`, right: side, left: null, solid: true, height: 256,
    color: '#888888', special: 0, tag: 0 }));
  p.map.sectors = [{ id: 's', floorHeight, ceilingHeight, light: 255, sky: false, tag }];
  p.map.entities = [{ id: 'player', type: 'player', name: 'Player', x: 0, y: 0, angle: 0 }, ...entities];
  validateProject(p);
  const state = createRuntime(p);
  state.playerStats.health = 1000;
  return { p, state, sector: state.sectors[0] };
}

const run = (p, state, tics, dt = 1 / 35) => {
  for (let i = 0; i < tics; i++) stepRuntime(p, state, dt, new Set());
};

test('hunt2: a crusher hurts for its damage argument, not its speed', () => {
  const { p, state, sector } = room({ ceilingHeight: 60 });
  // Ceiling_CrushAndRaise (tag, speed, crush, crushtype): 100 damage per tic while pressing.
  executeSpecial(p, state, 42, [1, 8, 100], { format: 'zdoom' });
  run(p, state, 12);
  assert.ok(state.playerStats.health <= 900, `the first press costs 100, health ${state.playerStats.health}`);
});

test('hunt2: Ceiling_LowerAndCrush crushes instead of backing off a monster', () => {
  const { p, state } = room({ ceilingHeight: 128 });
  executeSpecial(p, state, 43, [1, 8, 100], { format: 'zdoom' });
  run(p, state, 80);
  assert.ok(state.playerStats.health <= 900, `the lowering ceiling crushes, health ${state.playerStats.health}`);
});

test('hunt2: Floor_RaiseAndCrush crushes with its damage argument', () => {
  const { p, state } = room({ ceilingHeight: 70 });
  // (tag, speed, crush, crushmode): the floor rises to eight below its ceiling and hurts.
  executeSpecial(p, state, 28, [1, 8, 100], { format: 'zdoom' });
  run(p, state, 20);
  assert.ok(state.playerStats.health <= 900, `the raising floor crushes, health ${state.playerStats.health}`);
});

test('hunt2: Ceiling_LowerToFloor crushes with its damage argument', () => {
  const { p, state } = room({ ceilingHeight: 128 });
  // (tag, speed, change, crush, gap): gap 0 lowers it onto the floor, through the player.
  executeSpecial(p, state, 254, [1, 8, 0, 100, 0], { format: 'zdoom' });
  run(p, state, 90);
  assert.ok(state.playerStats.health <= 900, `the lowering ceiling crushes, health ${state.playerStats.health}`);
});

test('hunt2: crushing damage does not depend on the frame rate', () => {
  const { p, state } = room({ ceilingHeight: 56 });
  executeSpecial(p, state, 43, [1, 8, 1], { format: 'zdoom' });
  run(p, state, 35, 1 / 35);
  const slow = 1000 - state.playerStats.health;
  const { p: p2, state: state2 } = room({ ceilingHeight: 56 });
  executeSpecial(p2, state2, 43, [1, 8, 1], { format: 'zdoom' });
  run(p2, state2, 70, 1 / 70);
  const fast = 1000 - state2.playerStats.health;
  assert.ok(Math.abs(slow - fast) <= 1, `35 Hz lost ${slow}, 70 Hz lost ${fast}`);
});

test('hunt2: Floor_RaiseByTexture does not crash a project with no artwork', () => {
  const { p, state, sector } = room({ ceilingHeight: 2048 });
  assert.equal(p.assets, undefined, 'the blank project has no asset list');
  executeSpecial(p, state, 240, [1, 8, 0], { format: 'zdoom' });
  run(p, state, 60);
  assert.equal(sector.floorHeight, 0, 'there is no texture to raise by, so nothing moves');
});

test('hunt2: Floor_RaiseByTexture falls back to the first texture instead of 32000 units', () => {
  const { p, state, sector } = room({ ceilingHeight: 2048 });
  p.assets = [{ id: 'other_tex', name: 'OTHER', kind: 'texture', width: 1, height: 64, src: pngAsset() }];
  validateProject(p);
  executeSpecial(p, state, 240, [1, 8, 0], { format: 'zdoom' });
  run(p, state, 120);
  assert.equal(sector.floorHeight, 64, `GZDoom uses the first texture's height, floor ${sector.floorHeight}`);
});

const actionCtx = (p, state, entity, args) => ({ project: p, state, entity, actor: null, args, named: {} });

test('hunt2: A_RadiusDamage reads damage first and distance second', () => {
  const { p, state } = room({ ceilingHeight: 256 });
  const entity = { id: 'blast', type: 'enemy', x: 0, y: 0, health: 100 };
  state.entities.push(entity);
  state.player.x = 40; state.player.y = 0;  // inside a 64 radius, outside a 5 radius
  ACTIONS.A_RadiusDamage(actionCtx(p, state, entity, [5, 64]));
  assert.equal(state.playerStats.health, 995, `five damage inside the radius, health ${state.playerStats.health}`);
});

test('hunt2: A_Recoil pushes the actor backwards along its facing', () => {
  const { p, state } = room();
  const entity = { id: 'imp', type: 'enemy', x: 0, y: 0, angle: 0, health: 100 };
  ACTIONS.A_Recoil(actionCtx(p, state, entity, [8]));
  assert.ok(entity.vx < 0, `recoil is opposite the facing, vx ${entity.vx}`);
  assert.ok(Math.abs(entity.vx - (-8 * 35)) < 1e-6, `eight units a tic backwards, vx ${entity.vx}`);
});

test('hunt2: UDMF sector flats take their scale from the per-plane keys', () => {
  const records = udmfRecords(parseUDMF([
    'namespace = "zdoom";',
    'sector { texturefloor = "FLOOR1"; xscalefloor = 0.5; yscalefloor = 0.5; }',
  ].join('\n')));
  assert.equal(records.sectors[0].textureScale, .5, 'UDMF names a flat scale xscalefloor/yscalefloor');
});

test('hunt2: BEX sprite, sound and music renames import instead of being warned away', () => {
  const patch = parseDehacked([
    'Patch File for DeHackEd v3.0', '', '[SPRITES]', 'TROO = SARG', '',
    '[SOUNDS]', 'postact = sarc', '', '[MUSIC]', 'd_e1m1 = d_runnin',
  ].join('\n'));
  assert.deepEqual(patch.sprites, { TROO: 'SARG' });
  assert.deepEqual(patch.sounds, { POSTACT: 'SARC' });
  assert.deepEqual(patch.music, { D_E1M1: 'D_RUNNIN' });
  assert.deepEqual(patch.warnings, [], 'a rename is not a stray value outside a block');
});

test('hunt2: a BEX string key that does not start with a letter does not break the import', () => {
  const patch = parseDehacked(['Patch File for DeHackEd v3.0', '', '[STRINGS]', '_MYKEY = value'].join('\n'));
  assert.deepEqual(patch.strings, { _MYKEY: 'value' });
});

test('hunt2: merged code pointers keep their action name', () => {
  const patch = parseDehacked(['Patch File for DeHackEd v3.0', '', '[CODEPTR]', 'FRAME 12 = A_Look'].join('\n'));
  const merged = mergeDehackedPatches([{ name: 'a.deh', patch }]);
  assert.equal(merged.pointers.get(12), 'A_Look', 'the warning names the action, not [object Object]');
});

test('hunt2: a ZScript frame body that opens on the next line keeps its actions', () => {
  const actor = parseZScript(`class BodyTest : Actor { States { Spawn:
    TROO A 10
    {
      A_Look();
    }
    Loop; } }`).actors[0];
  assert.equal(actor.states[0].frames[0].body?.source, 'A_Look();');
  assert.equal(actor.states[0].frames[1].keyword, 'loop', 'the frame after the body survives');
});

test('hunt2: a DECORATE frame body on its own lines does not end the states block', () => {
  const actor = parseDecorate(`actor BodyTest 30001 { States { Spawn:
    TROO A 10
    {
      A_Look;
    }
    TROO B 10;
    Loop
  } }`).actors[0];
  const frames = actor.states[0].frames;
  assert.deepEqual(frames.map(frame => frame.body?.source ?? frame.sprite ?? frame.keyword),
    ['A_Look ;', 'TROO', 'loop'], 'the body and both frames after it survive');
});

test('hunt2: a DECORATE body holding a nested block ends at its own closing brace', () => {
  const actor = parseDecorate(`actor BodyTest 30001 { States { See:
    TROO A 3 { if (target) { A_Scream; } } TROO B 3;
    Loop
  } }`).actors[0];
  const frames = actor.states[0].frames;
  assert.match(frames[0].body.source, /if \( target \) \{ A_Scream ; \}$/);
  assert.deepEqual(frames.map(frame => frame.sprite ?? frame.keyword), ['TROO', 'TROO', 'loop'],
    'the frame after the body survives');
});

test('hunt2: A_SeekerMissile turns by turnmax, halved above the threshold', () => {
  const { p, state } = room({ ceilingHeight: 256 });
  // The player sits 90 degrees off the missile's heading, further than the 10 degree threshold.
  state.player.x = 0; state.player.y = 60; state.player.z = 41;
  state.time = 0.2;   // a homing step is skipped on the tic the missile spawns
  const missile = { id: 'seeker', x: 0, y: 0, z: 41, dx: 1, dy: 0, dz: 0, speed: 700,
    tracerId: '$player', spawnTic: 0 };
  state.projectiles.push(missile);
  ACTIONS.A_SeekerMissile(actionCtx(p, state, missile, [10, 30]));
  const heading = Math.atan2(missile.dy, missile.dx) * 180 / Math.PI;
  assert.ok(Math.abs(heading - 30) < 1e-6, `turnmax caps the halved 90 degree turn, heading ${heading}`);
});

test('hunt2: A_PlaySound and A_StartSound read the volume, not the channel', () => {
  const { p, state } = room();
  const entity = { id: 'imp', type: 'enemy', x: 0, y: 0, health: 100 };
  // DECORATE: A_PlaySound(sound, channel, volume); ZScript: A_StartSound(sound, slot, flags, volume).
  ACTIONS.A_PlaySound(actionCtx(p, state, entity, ['imp/sight', 5, 0.5]));
  ACTIONS.A_StartSound(actionCtx(p, state, entity, ['imp/sight', 0, 0, 0.25]));
  assert.deepEqual(state.sounds.map(sound => Math.round(sound.volume * 100) / 100), [.5, .25]);
});

test('hunt2: a named ZScript argument is found by its name, not by its position in the list', () => {
  const { p, state } = room();
  const entity = { id: 'imp', type: 'enemy', x: 0, y: 0, health: 100 };
  // ZScript's own marines write A_StartSound(Step, flags: CHANF_OVERLAP, volume: 0.2).
  ACTIONS.A_StartSound({ project: p, state, entity, actor: null, args: ['step'], named: { flags: 4, volume: 0.2 } });
  assert.equal(Math.round(state.sounds.at(-1).volume * 100) / 100, .2, 'the authored volume survives a skipped slot');
});

/** A PWAD from lumps, so a WAD-level rule can be proven end to end. */
function buildWad(lumps) {
  const directory = 12 + lumps.reduce((sum, [, data]) => sum + data.length, 0);
  const bytes = Buffer.alloc(directory + lumps.length * 16);
  bytes.write('PWAD'); bytes.writeUInt32LE(lumps.length, 4); bytes.writeUInt32LE(directory, 8);
  let offset = 12;
  lumps.forEach(([name, data], index) => {
    data.copy(bytes, offset);
    const entry = directory + index * 16;
    bytes.writeUInt32LE(offset, entry); bytes.writeUInt32LE(data.length, entry + 4); bytes.write(name, entry + 8, 8);
    offset += data.length;
  });
  return bytes;
}

function udmfWad(extra = []) {
  const text = `namespace = "zdoom";
vertex { x = -128; y = -128; } vertex { x = 128; y = -128; }
vertex { x = 128; y = 128; } vertex { x = -128; y = 128; }
linedef { v1 = 0; v2 = 1; sidefront = 0; blocking = true; }
linedef { v1 = 1; v2 = 2; sidefront = 0; blocking = true; }
linedef { v1 = 2; v2 = 3; sidefront = 0; blocking = true; }
linedef { v1 = 3; v2 = 0; sidefront = 0; blocking = true; }
sidedef { sector = 0; texturemiddle = "-"; }
sector { heightfloor = 0; heightceiling = 128; lightlevel = 160; texturefloor = "-"; textureceiling = "-"; }
thing { x = 0; y = 0; angle = 0; type = 1; single = true; }
`;
  const bytes = buildWad([['CUSTOM', Buffer.alloc(0)], ['TEXTMAP', Buffer.from(text)],
    ['ENDMAP', Buffer.alloc(0)], ['PLAYPAL', Buffer.alloc(768, 100)], ...extra]);
  return readWad(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

test('hunt2: a latin-1 byte in a MENUDEF does not abort the map import', () => {
  // Every other text lump is read as latin-1; a fatal UTF-8 decode here refused the whole map over
  // one accented character in a menu title, and GZDoom reads these lumps as bytes.
  const menudef = Buffer.concat([Buffer.from('LISTMENU "MainMenu"\n{\n  Position 97, 72\n'),
    Buffer.from([0xe9]), Buffer.from('\n}\n')]);
  assert.doesNotThrow(() => importWadMap(udmfWad([['MENUDEF', menudef]]), 'CUSTOM'));
});

test('hunt2: a menu row with no position or no text does not abort the map import', () => {
  // A directive missing an argument used to reach `null.slice` (or a NaN HUD position) and throw
  // out of the import instead of leaving one row out.
  const menudef = Buffer.from('LISTMENU "MainMenu"\n{\n  StaticText 34, 24\n  StaticText\n}\n');
  const { project } = importWadMap(udmfWad([['MENUDEF', menudef]]), 'CUSTOM');
  validateProject(project);
});

test('hunt2: a warp-marker ANIMATED record does not abort the map import', () => {
  // GZDoom reads a duration above 65535 as the SMMU "swirly" marker and skips the record; the
  // importer refused the whole WAD with "Invalid ANIMATED frame duration".
  const record = Buffer.alloc(23);
  record.write('WATER1', 1, 'latin1'); record.write('WATER4', 10, 'latin1');
  record.writeUInt32LE(65536, 19);
  const animated = Buffer.concat([record, Buffer.from([255])]);
  assert.doesNotThrow(() => importWadMap(udmfWad([['ANIMATED', animated]]), 'CUSTOM'));
});
