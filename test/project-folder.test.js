import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  packProject, unpackProject, isFolderDocument, readFolderFile, projectZipEntries, PROJECT_FILE, ASSET_DIRECTORY,
} from '../server/project-folder.js';
import { readProjectArchive } from '../server/project-archive.js';
import { createZipArchive } from '../server/export-build.js';
import { ProjectStore } from '../server/store.js';
import { createProject, validateProject } from '../shared/project.js';
import { assembleGameLevels, selectGameLevel } from '../shared/game-levels.js';
import { PNG } from 'pngjs';

const dataUrl = (mime, bytes) => `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;

/** A real PNG of the given size: validation parses the artwork, so a fake header will not do. */
function pngBytes(width, height) {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = 128; png.data[index + 3] = 255;
  }
  return PNG.sync.write(png);
}

/** A project with two identical sounds and a sprite: enough to prove splitting and sharing. */
function projectWithAssets() {
  const project = createProject();
  project.title = 'Folder project';
  project.assets = [
    { id: 'sound_a', name: 'PistolFire', kind: 'sound', src: dataUrl('audio/wav', 'RIFFaaaaWAVE') },
    { id: 'sound_b', name: 'PistolEcho', kind: 'sound', src: dataUrl('audio/wav', 'RIFFaaaaWAVE') },
    { id: 'sprite_a', name: 'TROO A1', kind: 'sprite', width: 41, height: 55, src: dataUrl('image/png', pngBytes(41, 55)) },
  ];
  return project;
}

function withDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'opendle-folder-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writePacked(directory, packed) {
  for (const file of packed.files) {
    mkdirSync(dirname(join(directory, file.path)), { recursive: true });
    writeFileSync(join(directory, file.path), file.bytes);
  }
}

test('packing a project splits each payload into a named file and keeps the document readable', () => {
  const packed = packProject(projectWithAssets(), { revision: 7 });
  assert.equal(packed.document.format, 'project-folder');
  assert.equal(packed.document.revision, 7);
  assert.equal(packed.assets, 3, 'three assets carry bytes');
  assert.equal(packed.inline, 0);
  // Two assets with the same bytes share one file, so a repeated sound is stored once.
  assert.equal(packed.files.length, 2);
  const paths = packed.files.map(file => file.path).sort();
  assert.match(paths[0], /^assets\/pistolfire-[0-9a-f]{8}\.wav$/, 'named after the asset that carried them');
  assert.match(paths[1], /^assets\/troo-a1-[0-9a-f]{8}\.png$/);
  const assets = packed.document.project.assets;
  assert.equal(assets[0].src, undefined, 'the bytes are not in the document');
  assert.match(assets[0].file, /^assets\/pistolfire-[0-9a-f]{8}\.wav$/);
  assert.equal(assets[0].file, assets[1].file, 'the same bytes are one file');
  assert.equal(JSON.stringify(packed.document).includes('UklGRg'), false, 'no base64 left in the document');
});

test('a src that is not a data URL is left in the document', () => {
  const project = createProject();
  project.assets = [{ id: 'link', name: 'External', kind: 'texture', src: 'https://example.test/tex.png' }];
  const packed = packProject(project);
  assert.equal(packed.inline, 1, 'a URL is not a payload we hold');
  assert.equal(packed.files.length, 0);
  assert.equal(packed.document.project.assets[0].src, 'https://example.test/tex.png');
  assert.equal(packed.document.project.assets[0].file, undefined);
});

// The actor table and the campaign are the two imports that dwarf everything else, so they get a
// file of their own and the document stays something a person can open.
test('the imported actor table and campaign live in their own files', () => {
  const project = createProject();
  project.actors = [{ id: 'DoomImp', name: 'DoomImp', health: 60 }];
  project.game = { levels: [{ id: 'MAP01' }], episodes: [] };
  const packed = packProject(project);
  assert.deepEqual(packed.document.sections, { actors: 'actors.json', game: 'game.json' });
  assert.equal(packed.document.project.actors, undefined);
  assert.equal(packed.document.project.game, undefined);
  assert.deepEqual(packed.files.map(file => file.path).sort(), ['actors.json', 'game.json']);
  const back = unpackProject(structuredClone(packed.document), path => {
    const file = packed.files.find(candidate => candidate.path === path);
    return file ? file.bytes : null;
  });
  assert.equal(back.project.actors[0].id, 'DoomImp');
  assert.equal(back.project.game.levels[0].id, 'MAP01');
  // A project without them simply has no section files.
  const plain = packProject(createProject());
  assert.deepEqual(plain.document.sections, {});
  assert.equal(plain.files.length, 0);
});

test('a folder round-trips: the assets come back as the data URLs the engine reads', t => {
  const directory = withDirectory(t);
  const packed = packProject(projectWithAssets(), { revision: 2 });
  writePacked(directory, packed);
  const unpacked = unpackProject(structuredClone(packed.document), path => readFolderFile(directory, path));
  assert.equal(unpacked.revision, 2);
  assert.equal(unpacked.project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
  assert.equal(unpacked.project.assets[1].src, unpacked.project.assets[0].src);
  assert.equal(unpacked.project.assets[2].src, dataUrl('image/png', pngBytes(41, 55)), 'the extension decides the mime');
  // The file each payload came from stays on the asset: it is what lets a save name the file
  // instead of posting the bytes back.
  assert.deepEqual(unpacked.project.assets.map(asset => asset.file),
    ['assets/pistolfire-d118cfa3.wav', 'assets/pistolfire-d118cfa3.wav', 'assets/troo-a1-9c8b305d.png']);
});

test('a missing asset file is reported instead of loading a project with holes', t => {
  const directory = withDirectory(t);
  const packed = packProject(projectWithAssets());
  assert.throws(() => unpackProject(structuredClone(packed.document), path => readFolderFile(directory, path)),
    /asset files are missing/);
});

test('folder revisions are validated instead of silently turning corrupted values into revision zero', () => {
  for (const revision of [-1, undefined, '5', 1.5]) {
    const document = { ...packProject(createProject()).document, revision };
    assert.throws(() => unpackProject(document), /revision is invalid/);
  }
});

test('a document cannot read outside its own folder', t => {
  const directory = withDirectory(t);
  writeFileSync(join(directory, 'outside.txt'), 'secret');
  assert.equal(readFolderFile(directory, '../outside.txt'), null, 'a sibling of the folder is out of reach');
  assert.equal(readFolderFile(directory, '/etc/passwd'), null, 'an absolute path is out of reach');
  assert.equal(readFolderFile(directory, 'assets/../../outside.txt'), null);
  writeFileSync(join(directory, 'inside.txt'), 'fine');
  assert.equal(readFolderFile(directory, 'inside.txt').toString(), 'fine', 'the project keeps its own files');
});

test('saving writes a folder of files, and reopening it gives the same project', t => {
  const directory = withDirectory(t);
  const path = join(directory, 'project.json');
  const store = new ProjectStore(path);
  const project = projectWithAssets();
  validateProject(project);
  store.update(project, 0);
  const entry = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8')).projects[0];
  const folder = join(directory, entry.file);
  assert.equal(dirname(entry.file).endsWith('folder-project'), true);
  assert.deepEqual(entry.file.split(/[\\/]/).slice(-2), ['folder-project', PROJECT_FILE], 'the project is a folder, not one file');
  const document = JSON.parse(readFileSync(folder, 'utf8'));
  assert.equal(document.format, 'project-folder');
  assert.equal(JSON.stringify(document).includes('UklGRg'), false, 'no base64 in the saved document');
  const files = readdirSync(join(dirname(folder), ASSET_DIRECTORY)).sort();
  assert.equal(files.length, 2);
  assert.ok(files.some(name => name.endsWith('.wav')) && files.some(name => name.endsWith('.png')));
  const reopened = new ProjectStore(path).snapshot();
  assert.equal(reopened.project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
  assert.equal(reopened.project.assets[2].src, dataUrl('image/png', pngBytes(41, 55)));
  assert.equal(reopened.revision, 1);
});

test('a save keeps the payload files it already wrote and drops the ones nothing names', t => {
  const directory = withDirectory(t);
  const path = join(directory, 'project.json');
  const store = new ProjectStore(path);
  const project = projectWithAssets();
  store.update(project, 0);
  const entry = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8')).projects[0];
  const assets = join(directory, dirname(entry.file), ASSET_DIRECTORY);
  const first = readdirSync(assets).sort();
  const wav = join(assets, first.find(name => name.endsWith('.wav')));
  const writtenAt = readFileSync(wav);
  // The same project again: nothing changed, so the payload files are the same files.
  store.update(project, 1);
  assert.deepEqual(readdirSync(assets).sort(), first);
  assert.deepEqual(readFileSync(wav), writtenAt);
  // Replacing one sound leaves the shared file alone and adds one, rather than piling up.
  const changed = structuredClone(project);
  changed.assets[0].src = dataUrl('audio/wav', 'RIFFbbbbWAVE');
  store.update(changed, 2);
  const after = readdirSync(assets).sort();
  assert.equal(after.filter(name => name.endsWith('.wav')).length, 2, 'the shared file and the new one');
  assert.ok(after.includes(first.find(name => name.endsWith('.png'))), 'the sprite is untouched');
  // Dropping an asset drops its file.
  const fewer = structuredClone(changed);
  fewer.assets = fewer.assets.filter(asset => asset.id !== 'sprite_a');
  store.update(fewer, 3);
  assert.equal(readdirSync(assets).some(name => name.endsWith('.png')), false);
});

test('repeated folder saves persist campaign and actor edits across reopen and restart', t => {
  const directory = withDirectory(t), file = join(directory, 'project.json');
  const store = new ProjectStore(file);
  const project = assembleGameLevels([
    { id: 'MAP01', project: { ...createProject(), assets: [] } }, { id: 'MAP02', project: { ...createProject(), assets: [] } },
  ], 'MAP01', 'Saved campaign').project;
  project.actors = [{ id: 'actor_probe', name: 'Probe', health: 60,
    states: { labels: { Spawn: 0 }, frames: [{ kind: 'stop', label: 'Spawn' }] } }];
  const first = store.adopt(project);
  project.map.entities.find(entity => entity.id === 'pickup').x = 123;
  project.variables.score = 17;
  selectGameLevel(project, 'MAP02');
  project.map.entities.find(entity => entity.id === 'pickup').x = 456;
  project.actors[0].health = 99;
  project.game.levels[0].name = 'Renamed level';
  project.game.entry = 'MAP02';
  validateProject(project);
  const saved = store.update(project, first.revision);
  const expected = structuredClone(saved.project);
  for (const result of [store.open(saved.projectId), new ProjectStore(file).snapshot()]) {
    assert.deepEqual(result.project, expected, 'all saved sections, not just the top-level map, come back');
    assert.equal(result.project.game.active, 'MAP02');
    selectGameLevel(result.project, 'MAP01');
    assert.equal(result.project.variables.score, 17);
    assert.equal(result.project.map.entities.find(entity => entity.id === 'pickup').x, 123);
    selectGameLevel(result.project, 'MAP02');
    assert.equal(result.project.map.entities.find(entity => entity.id === 'pickup').x, 456);
  }
});

test('reimporting and promoting a temporary project replaces old campaign sections', t => {
  const directory = withDirectory(t), file = join(directory, 'project.json'), store = new ProjectStore(file);
  const campaign = () => assembleGameLevels([
    { id: 'MAP01', project: { ...createProject(), assets: [] } }, { id: 'MAP02', project: { ...createProject(), assets: [] } },
  ], 'MAP01', 'Same title').project;
  store.adopt(campaign());
  store.adopt(campaign(), undefined, { temporary: true });
  const updated = campaign();
  updated.game.levels[1].name = 'Latest import';
  selectGameLevel(updated, 'MAP02');
  updated.variables.score = 42;
  const temporary = store.adopt(updated, undefined, { temporary: true });
  assert.deepEqual(store.open('temporary').project, temporary.project, 'reimport refreshes the temporary section files');
  const promoted = store.update(temporary.project, temporary.revision);
  assert.deepEqual(new ProjectStore(file).snapshot().project, promoted.project, 'promotion refreshes an existing saved folder');
});

test('a failed document write cannot mix new campaign sections into the old saved document', t => {
  const directory = withDirectory(t), file = join(directory, 'project.json'), store = new ProjectStore(file);
  const project = assembleGameLevels(['MAP01', 'MAP02'].map(id => ({
    id, project: { ...createProject(), assets: [] },
  })), 'MAP01', 'Atomic campaign').project;
  store.adopt(project);
  const before = store.snapshot(), listed = store.list();
  const entry = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8')).projects[0];
  const edited = structuredClone(before.project);
  edited.game.entry = 'MAP02';
  edited.game.levels[1].name = 'New campaign section';
  edited.variables.score = 23;
  const obstacle = `${join(directory, entry.file)}.tmp`;
  mkdirSync(obstacle);
  assert.throws(() => store.update(edited, before.revision), /EISDIR/);
  assert.deepEqual(store.snapshot(), before);
  assert.deepEqual(store.list(), listed);
  assert.deepEqual(new ProjectStore(file).snapshot(), before, 'failed save leaves an exact old snapshot, not mixed revisions');
  rmSync(obstacle, { recursive: true });
  const saved = store.update(edited, before.revision);
  assert.deepEqual(new ProjectStore(file).snapshot().project, saved.project, 'retry works at the same revision');
});

test('saving an older folder migrates mutable sections without rewriting them before commit', t => {
  const directory = withDirectory(t), file = join(directory, 'project.json'), store = new ProjectStore(file);
  const project = assembleGameLevels(['MAP01', 'MAP02'].map(id => ({
    id, project: { ...createProject(), assets: [] },
  })), 'MAP01', 'Legacy sections').project;
  const first = store.adopt(project);
  const entry = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8')).projects[0];
  const folder = dirname(join(directory, entry.file)), legacy = packProject(project, { revision: first.revision });
  writePacked(folder, legacy);
  writeFileSync(join(directory, entry.file), JSON.stringify(legacy.document));
  const legacyGame = readFileSync(join(folder, 'game.json'));
  const edited = structuredClone(project); edited.game.entry = 'MAP02';
  const originalIndexWriter = store.saveIndex;
  store.saveIndex = () => {
    assert.deepEqual(readFileSync(join(folder, 'game.json')), legacyGame, 'old sections survive until the index commits');
    throw new Error('Legacy migration interrupted');
  };
  assert.throws(() => store.update(edited, first.revision), /migration interrupted/);
  assert.deepEqual(new ProjectStore(file).snapshot().project, project);
  store.saveIndex = originalIndexWriter;
  store.update(edited, first.revision);
  assert.equal(existsSync(join(folder, 'game.json')), false, 'the obsolete mutable section is retired after success');
  assert.equal(new ProjectStore(file).snapshot().project.game.entry, 'MAP02');
});

test('an index failure rolls a published project document back without deleting its assets', t => {
  const directory = withDirectory(t), file = join(directory, 'project.json'), store = new ProjectStore(file);
  store.adopt(projectWithAssets());
  const before = store.snapshot();
  const edited = structuredClone(before.project);
  edited.assets[0].src = dataUrl('audio/wav', 'RIFFeditWAVE');
  edited.assets = edited.assets.filter(asset => asset.id !== 'sprite_a');
  edited.variables.score = 99;
  store.saveIndex = () => { throw new Error('Simulated index failure'); };
  assert.throws(() => store.update(edited, before.revision), /Simulated index failure/);
  assert.deepEqual(store.snapshot(), before);
  assert.deepEqual(new ProjectStore(file).snapshot(), before);
});

test('a cleanup error reports a warning but does not misreport a committed save as failed', t => {
  const directory = withDirectory(t), file = join(directory, 'project.json'), store = new ProjectStore(file);
  store.adopt(projectWithAssets());
  const entry = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8')).projects[0];
  mkdirSync(join(directory, dirname(entry.file), 'assets', 'cleanup-obstruction'));
  const errors = [];
  t.mock.method(console, 'error', message => errors.push(message));
  const project = store.snapshot().project; project.variables.score = 45;
  const saved = store.update(project, store.snapshot().revision);
  assert.match(saved.warning, /Project saved, but old files could not be cleaned up/);
  assert.deepEqual(errors, [saved.warning]);
  assert.deepEqual(new ProjectStore(file).snapshot().project, saved.project);
});

test('a studio project that was one JSON file moves into a folder and leaves no copy', t => {
  const directory = withDirectory(t);
  const path = join(directory, 'project.json');
  const project = projectWithAssets();
  const store = new ProjectStore(path);
  const adopted = store.adopt(project, project.title);
  // An installation from before the folder format: one big file named after the project.
  const legacy = join(directory, 'projects', `${adopted.projectId}.json`);
  mkdirSync(dirname(legacy), { recursive: true });
  writeFileSync(legacy, JSON.stringify(store.snapshot()));
  const index = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8'));
  index.projects[0].file = `projects/${adopted.projectId}.json`;
  writeFileSync(join(directory, 'projects.json'), JSON.stringify(index));
  const migrated = new ProjectStore(path);
  assert.equal(migrated.snapshot().project.title, 'Folder project');
  assert.equal(migrated.snapshot().project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'), 'the old file still opens');
  migrated.update(project, migrated.snapshot().revision);
  assert.equal(existsSync(legacy), false, 'the single-file project is retired');
  assert.equal(existsSync(join(directory, 'projects', adopted.projectId, PROJECT_FILE)), true);
});

// Opening a project is enough to split it: an installation whose document predates the folder
// format used to keep its base64 until somebody saved, so a 69 MiB project.json survived every
// version that could have read it.
test('starting the studio splits a single-file project without waiting for a save', t => {
  const directory = withDirectory(t), path = join(directory, 'project.json');
  const project = projectWithAssets();
  const seeded = new ProjectStore(path);
  const adopted = seeded.adopt(project, project.title);
  // An installation from before the folder format: the document with its payloads inline.
  const legacy = join(directory, 'projects', `${adopted.projectId}.json`);
  writeFileSync(legacy, JSON.stringify({ project: seeded.snapshot().project, revision: adopted.revision }));
  const index = JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8'));
  index.projects[0].file = `projects/${adopted.projectId}.json`;
  writeFileSync(join(directory, 'projects.json'), JSON.stringify(index));

  const store = new ProjectStore(path);
  assert.equal(store.snapshot().project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'),
    'the payloads are still data URLs in memory, which is what the renderer reads');
  const document = readFileSync(join(directory, 'projects', adopted.projectId, PROJECT_FILE), 'utf8');
  assert.equal(document.includes('data:'), false, 'the document on disk holds no base64 payloads');
  assert.equal(document.includes('RIFFaaaaWAVE'.toString('base64')), false, 'not even the payload bytes');
  const packed = JSON.parse(document);
  assert.ok(packed.project.assets.every(asset => typeof asset.file === 'string'),
    'every asset names the file its bytes live in');
  for (const asset of packed.project.assets) assert.equal(existsSync(join(directory, 'projects', adopted.projectId, asset.file)), true);
  assert.equal(existsSync(legacy), false, 'the inline copy is gone');
  assert.equal(JSON.parse(readFileSync(join(directory, 'projects.json'), 'utf8')).projects[0].file,
    `projects/${adopted.projectId}/${PROJECT_FILE}`, 'the index points at the folder');
  assert.deepEqual(readdirSync(join(directory, 'projects', adopted.projectId, ASSET_DIRECTORY)).length, 2,
    'the three payloads became two files, because the two identical sounds share one');
});

test('a legacy project at the top of the project folder is adopted, split and retired on start', t => {
  const directory = withDirectory(t), path = join(directory, 'project.json');
  const project = projectWithAssets();
  // The first format: one `project.json` beside the index, with no project list at all.
  writeFileSync(path, JSON.stringify(project));
  const store = new ProjectStore(path);
  assert.equal(store.snapshot().project.title, 'Folder project');
  const id = store.snapshot().projectId;
  assert.equal(existsSync(join(directory, 'projects', id, PROJECT_FILE)), true);
  assert.equal(readFileSync(join(directory, 'projects', id, PROJECT_FILE), 'utf8').includes('data:'), false);
  assert.equal(existsSync(path), false, 'the 69 MiB single file this replaces is retired');
  assert.deepEqual(new ProjectStore(path).snapshot().project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
});

// Self-containment is a property, not a promise: everything a project needs is in its folder, and
// nothing in the document points at a file, a URL or another asset.
test('a saved project is self-contained: no external reference survives the split', () => {
  const project = projectWithAssets();
  project.actors = [{ id: 'DoomImp', name: 'DoomImp' }];
  project.game = { levels: [{ id: 'MAP01', name: 'Entryway' }] };
  const packed = packProject(project, { revision: 1 });
  const text = JSON.stringify(packed.document);
  // No URL, no absolute path, no file name of a payload in the document.
  assert.equal(/https?:\/\//.test(text), false, 'no remote reference');
  assert.equal(/(^|[^a-z])(\/[Hh]ome|\/mnt|\/usr|[A-Za-z]:\\\\)/.test(text), false, 'no absolute path');
  const referenced = [...(packed.document.project.assets || []).map(asset => asset.file),
    ...Object.values(packed.document.sections || {})].filter(Boolean);
  const written = new Set(packed.files.map(file => file.path));
  for (const path of referenced) {
    assert.equal(written.has(path), true, `${path} is in the folder`);
    assert.equal(path.startsWith('/') || path.includes('..'), false, `${path} stays inside the folder`);
  }
  // Every payload is accounted for: a data URL in the project, a file on disk, or neither (a URL
  // the project points at, which validation refuses for every asset kind that carries bytes).
  for (const asset of packed.document.project.assets) {
    assert.equal(Boolean(asset.src) && Boolean(asset.file), false, `${asset.id} is in one place, not two`);
    assert.equal(Boolean(asset.src) || Boolean(asset.file), true, `${asset.id} keeps its bytes`);
  }
});

test('an asset whose bytes are not embedded is refused by validation', () => {
  const project = projectWithAssets();
  project.assets[2].src = 'https://example.test/troo.png';
  assert.throws(() => validateProject(project), /embedded PNG/);
  const sound = projectWithAssets();
  sound.assets[0].src = 'blob:http://localhost/1234';
  assert.throws(() => validateProject(sound), /embedded WAV\/OGG\/MP3/);
});

test('an exported folder zips and unpacks back to the same project', async () => {
  const project = projectWithAssets();
  const entries = projectZipEntries(project, { revision: 5 });
  assert.equal(entries[0].path, PROJECT_FILE);
  assert.ok(entries.some(entry => entry.path.endsWith('.wav')));
  const bytes = createZipArchive(entries, new Date('2026-01-01T00:00:00Z'));
  const unpacked = await readProjectArchive(bytes);
  assert.equal(unpacked.revision, 5);
  assert.equal(unpacked.project.title, 'Folder project');
  assert.equal(unpacked.project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
});

test('a folder zipped from a desktop reads back from inside its own directory', async () => {
  const project = projectWithAssets();
  const entries = projectZipEntries(project, { revision: 2 });
  // The way an OS "compress folder" writes it: everything under the folder's own name.
  const wrapped = entries.map(entry => ({ ...entry, path: `MyGame/${entry.path}` }));
  const unpacked = await readProjectArchive(createZipArchive(wrapped, new Date()));
  assert.equal(unpacked.project.title, 'Folder project');
  assert.equal(unpacked.project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'), 'its payloads resolve inside the directory');
  // A document that names its files with a leading `./` is the same document.
  const document = JSON.parse(entries[0].data.toString('utf8'));
  for (const asset of document.project.assets || []) if (asset.file) asset.file = `./${asset.file}`;
  const saved = createZipArchive([{ ...entries[0], data: Buffer.from(JSON.stringify(document)) },
    ...entries.slice(1)], new Date());
  const dotted = await readProjectArchive(saved);
  assert.equal(dotted.project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
});

test('an archive without a project document, or with a hostile path, is refused', async () => {
  const bytes = createZipArchive([{ path: 'assets/x.png', data: Buffer.from('x'), mode: 0o644 }], new Date());
  await assert.rejects(() => readProjectArchive(bytes), /no project\.json/);
  const traversal = createZipArchive([
    { path: PROJECT_FILE, data: Buffer.from(JSON.stringify({ project: { title: 'T' }, revision: 0 })), mode: 0o644 },
    { path: '../escape.txt', data: Buffer.from('x'), mode: 0o644 },
  ], new Date());
  await assert.rejects(() => readProjectArchive(traversal), /not safe|invalid relative path/);
  assert.equal(isFolderDocument({ project: {} }), false);
});

// The studio's export is the folder format, zipped: a zipped folder can be browsed, edited and
// put back, where a base64 blob could only be parsed. This drives the two routes that do it.
test('export posts a project folder zip that opens again through the unpack route', async t => {
  const { createApp } = await import('../server/index.js');
  const directory = withDirectory(t);
  const store = new ProjectStore(join(directory, 'project.json'));
  const project = projectWithAssets();
  store.update(project, 0);
  const { app } = createApp({ store, token: 'folder-test', projectsDir: directory, environment: {} });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const authorized = { Authorization: 'Bearer folder-test' };

  const exported = await fetch(`${url}/api/export/project`, { headers: authorized });
  assert.equal(exported.status, 200, await exported.clone().text());
  assert.match(exported.headers.get('content-disposition'), /folder-project\.opendle\.zip/);
  assert.equal(exported.headers.get('x-opendle-assets'), '2', 'one shared wav and one sprite');
  const bytes = Buffer.from(await exported.arrayBuffer());

  const unpacked = await fetch(`${url}/api/project/unpack`, { method: 'POST',
    headers: { ...authorized, 'Content-Type': 'application/octet-stream' }, body: bytes });
  assert.equal(unpacked.status, 200, await unpacked.clone().text());
  const payload = await unpacked.json();
  assert.equal(payload.project.title, 'Folder project');
  assert.equal(payload.project.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
  assert.equal(payload.project.assets[2].src, dataUrl('image/png', pngBytes(41, 55)));
  assert.equal(payload.revision, 1);
  validateProject(payload.project);

  // Without the session token neither route answers.
  assert.equal((await fetch(`${url}/api/export/project`)).status, 401);
  assert.equal((await fetch(`${url}/api/project/unpack`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes })).status, 401);
});

test('exporting current editor edits round-trips them without saving over the stored project', async t => {
  const { createApp } = await import('../server/index.js');
  const directory = withDirectory(t), store = new ProjectStore(join(directory, 'project.json'));
  store.adopt(projectWithAssets());
  const saved = store.snapshot(), edited = structuredClone(saved.project);
  edited.map.entities.find(entity => entity.id === 'pickup').x = 321;
  edited.variables.score = 57;
  edited.assets[0].src = dataUrl('audio/wav', 'RIFFeditWAVE');
  const { app } = createApp({ store, token: 'folder-test', projectsDir: directory });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer folder-test', 'Content-Type': 'application/json' };
  const exported = await fetch(`${url}/api/export/project`, { method: 'POST', headers,
    body: JSON.stringify({ project: edited }) });
  assert.equal(exported.status, 200, await exported.clone().text());
  const bytes = Buffer.from(await exported.arrayBuffer());
  const unpacked = await fetch(`${url}/api/project/unpack`, { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: bytes });
  assert.equal(unpacked.status, 200);
  // The round trip names the file each payload ended up in, which is a property of the export
  // rather than of the document that was posted; everything else must come back untouched.
  const withoutFiles = value => ({ ...value,
    assets: (value.assets || []).map(({ file, ...asset }) => asset) });
  assert.deepEqual(withoutFiles((await unpacked.json()).project), withoutFiles(edited),
    'Open project restores the exported edits and asset changes');
  assert.deepEqual(store.snapshot(), saved, 'export does not change the stored project or its revision');
  assert.deepEqual(new ProjectStore(join(directory, 'project.json')).snapshot(), saved);
  assert.equal((await fetch(`${url}/api/export/project`, { method: 'POST', headers, body: '{}' })).status, 400,
    'a missing editor snapshot must not silently export the older saved project');
  assert.equal((await fetch(`${url}/api/export/project`, { method: 'POST', headers,
    body: JSON.stringify({ project: { ...edited, map: null } }) })).status, 400);
  assert.equal((await fetch(`${url}/api/export/project`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: edited }) })).status, 401);
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const snapshotRequest = (handler, name) => {
    const request = handler.slice(0, handler.indexOf('if (!response.ok)'));
    assert.match(request, /method: 'POST'/, `${name} sends a snapshot`);
    assert.match(request, /JSON\.stringify\(\{ project \}\)/, `${name} sends the current editor project`);
  };
  snapshotRequest(source.slice(source.indexOf("$('export').addEventListener")), 'export');
  // The playable-app button opens a menu of two runtimes; both of them export through the
  // same function, which is the one that has to carry the current editor project.
  const handler = source.slice(source.indexOf("$('export-build').addEventListener"));
  const menu = handler.slice(0, handler.indexOf("$('open').addEventListener"));
  assert.match(menu, /submenu: bundledTargetItems\(\)/, 'the bundled runtime is offered');
  assert.match(menu, /exportBuild\('portable'\)/, 'the small build is offered too');
  // The bundled entries are built per platform by bundledTargetItems(), which has to send the
  // platform it chose; every one of those runs through the same exportBuild() above.
  const targets = source.slice(source.indexOf('function bundledTargetItems('));
  assert.match(targets.slice(0, targets.indexOf('async function exportBuild(')),
    /exportBuild\('bundled', target\)/, 'the bundled runtime is built for the chosen platform');
  snapshotRequest(source.slice(source.indexOf('async function exportBuild(')), 'export-build');
});

// A save carries the document, never the bytes. A project with a 216 MB model is 289 MB of base64,
// which the save request refused as too large — and building that body cost the renderer hundreds of
// megabytes on every automatic save.
test('a save names its payload files instead of carrying the bytes', async t => {
  const { createApp } = await import('../server/index.js');
  const directory = withDirectory(t), path = join(directory, 'project.json');
  const store = new ProjectStore(path);
  const adopted = store.adopt(projectWithAssets());
  const { app } = createApp({ store, token: 'payload-test', projectsDir: directory, environment: {} });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`, headers = { Authorization: 'Bearer payload-test' };
  const upload = async asset => {
    const mime = asset.src.slice(5, asset.src.indexOf(';'));
    const response = await fetch(`${url}/api/project/assets?name=${encodeURIComponent(asset.name)}&mime=${encodeURIComponent(mime)}`,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(asset.src.slice(asset.src.indexOf(',') + 1), 'base64') });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };

  // The editor uploads each changed payload once, then sends the document with a `file` where the
  // bytes were — the shape `projectRequestBody()` produces.
  const project = store.snapshot().project;
  for (const asset of project.assets) {
    asset.file = (await upload(asset)).file;
    delete asset.src;
  }
  const saved = store.update(project, adopted.revision);
  assert.equal(saved.saved.assets, 2, 'the two identical sounds are one file again');
  const document = readFileSync(join(directory, 'projects', adopted.projectId, PROJECT_FILE), 'utf8');
  assert.equal(document.includes('data:'), false, 'the stored document holds no payload');
  assert.equal(document.includes('RIFFaaaaWAVE'.toString('base64')), false);

  // Reopening puts the bytes back as the data URLs the engine reads.
  const reopened = new ProjectStore(path).snapshot().project;
  assert.equal(reopened.assets[0].src, dataUrl('audio/wav', 'RIFFaaaaWAVE'));
  assert.equal(reopened.assets[2].src, dataUrl('image/png', pngBytes(41, 55)));
  validateProject(reopened);
});

test('a document that names a file the folder does not hold says so instead of saving a hole', t => {
  const directory = withDirectory(t), path = join(directory, 'project.json'), store = new ProjectStore(path);
  store.adopt(projectWithAssets());
  const project = store.snapshot().project;
  delete project.assets[0].src;
  project.assets[0].file = 'assets/nothing-here.wav';
  assert.throws(() => store.update(project, store.snapshot().revision), {
    status: 409, message: /names assets\/nothing-here\.wav, which is not in this project folder/,
  });
});

test('a payload uploaded before its project exists is stored for the save that names it', async t => {
  const { createApp } = await import('../server/index.js');
  const directory = withDirectory(t), path = join(directory, 'project.json');
  const store = new ProjectStore(path);
  const { app } = createApp({ store, token: 'payload-test', projectsDir: directory, environment: {} });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`, headers = { Authorization: 'Bearer payload-test' };

  // Nothing is open yet: the bytes wait in the upload cache.
  const response = await fetch(`${url}/api/project/assets?name=First%20sound&mime=audio%2Fwav`,
    { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: Buffer.from('RIFFfirstWAVE') });
  assert.equal(response.status, 200, await response.clone().text());
  const { file } = await response.json();
  assert.match(file, /^uploads\/assets\/first-sound-[0-9a-f]{8}\.wav$/);
  assert.equal(existsSync(join(directory, file)), true);

  const project = projectWithAssets();
  project.assets = [{ id: 'sound_a', name: 'First sound', kind: 'sound', file }];
  store.adopt(project, 'Fresh import');
  assert.equal(store.snapshot().project.assets[0].src, dataUrl('audio/wav', 'RIFFfirstWAVE'),
    'the first save of an import reads the payload it uploaded before it existed');
  // The cache belongs to no project, so a start-up clears it.
  new ProjectStore(path);
  assert.equal(existsSync(join(directory, 'uploads')), false);
});

test('the payload route refuses anything that is not a stream of bytes', async t => {
  const { createApp } = await import('../server/index.js');
  const directory = withDirectory(t), store = new ProjectStore(join(directory, 'project.json'));
  store.adopt(projectWithAssets());
  const { app } = createApp({ store, token: 'payload-test', projectsDir: directory, environment: {} });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`, headers = { Authorization: 'Bearer payload-test' };
  const post = (body, type = 'application/octet-stream', authorized = true) =>
    fetch(`${url}/api/project/assets`, { method: 'POST',
      headers: { ...(authorized ? headers : {}), 'Content-Type': type }, body });

  assert.equal((await post('{}', 'application/json')).status, 415);
  assert.equal((await post('', 'application/octet-stream')).status, 400, 'an empty payload is not an asset');
  assert.equal((await post('RIFFaaaaWAVE', 'application/octet-stream', false)).status, 401, 'without the session token');
  const good = await post('RIFFaaaaWAVE');
  assert.equal(good.status, 200);
  assert.equal((await good.json()).bytes, 'RIFFaaaaWAVE'.length);
});

test('an HDR sky opens as the file it is, and the document still validates', () => {
  const project = createProject();
  project.assets = [...(project.assets || []), { id: 'nebula', name: 'nebula.exr', kind: 'sky', format: 'exr', width: 8, height: 4,
    src: `data:image/x-exr;base64,${Buffer.from('not really an exr').toString('base64')}` }];
  const { document, files } = packProject(project, { revision: 3 });
  const stored = new Map(files.map(file => [file.path, file.bytes]));
  const sky = document.project.assets.find(asset => asset.id === 'nebula');
  assert.ok(stored.has(sky.file));
  const read = [];
  const opened = unpackProject(document, path => { read.push(path); return stored.get(path) || null; },
    { reference: path => stored.has(path) });
  const reopened = opened.project.assets.find(asset => asset.id === 'nebula');
  assert.equal(reopened.src, undefined, 'no 63 MB base64 copy is held for an 8K EXR');
  assert.equal(reopened.file, sky.file);
  assert.equal(read.includes(sky.file), false, 'the file is not even read');
  assert.doesNotThrow(() => validateProject(opened.project));
  assert.throws(() => validateProject({ ...opened.project, assets: opened.project.assets.map(asset =>
    asset.id === 'nebula' ? { ...asset, format: 'png', file: 'assets/nebula.png' } : asset) }), /HDR, EXR or DDS/);
});
