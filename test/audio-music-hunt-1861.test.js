/**
 * Audio/music bughunt regressions (baseline 1861e7f).
 *
 * Every fixture reaches the public path a player or an importer uses: a validated
 * project for the runtime, `assembleGameLevels` for a MAPINFO soundtrack, and the
 * music scheduler's own fake Web Audio context. Each case is first run against the
 * unfixed implementation and fails for the claimed reason.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { applyLevelMusic, assembleGameLevels, parseLevelRoutes } from '../shared/game-levels.js';
import { mapInfoMusic } from '../shared/wad.js';
import { musicReport, resolveMusicAsset } from '../shared/music.js';
import { createAudioPlayer } from '../public/audio.js';
import { createMusicScheduler } from '../public/music-player.js';

const OGG = 'data:audio/ogg;base64,bGV2ZWwy';
const WAV = 'data:audio/wav;base64,AAAA';

/** A validated project whose only soundtrack is a streamed PK3 track. */
function streamedMusicProject() {
  const project = createProject();
  project.assets = [{ id: 'snd_level2', name: 'MUSIC/LEVEL2.OGG', kind: 'sound', music: true, src: OGG }];
  project.environment = { ...project.environment, music: 'MUSIC/LEVEL2.OGG', musicAsset: 'snd_level2' };
  validateProject(project);
  return project;
}

class StreamContext {
  constructor() { this.destination = {}; this.currentTime = 0; this.sampleRate = 8000; this.started = 0; }
  decodeAudioData() { return Promise.resolve({ duration: 10 }); }
  createGain() { return { gain: { value: 1, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
  createBufferSource() {
    const context = this;
    return { buffer: null, loop: false, connect() {}, disconnect() {}, stop() {}, start() { context.started++; } };
  }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

function playingState(extra = {}) {
  return { settings: { muted: false, volume: 1, musicVolume: 1 }, sounds: [], soundOverflow: 0,
    gameScreen: 'playing', player: { x: 0, y: 0, z: 0, angle: 0, pitch: 0 }, ...extra };
}

test('musicInfo reports the streamed soundtrack that is actually playing', async () => {
  const context = new StreamContext();
  const errors = [];
  const player = createAudioPlayer(streamedMusicProject(), message => errors.push(message), StreamContext, context);
  player.update(playingState());
  await new Promise(resolve => setImmediate(resolve));
  const info = player.musicInfo();
  player.dispose();
  assert.equal(context.started, 1, 'the streamed track started');
  assert.deepEqual(errors, []);
  // The status line reads these: false/null/false made it claim the level has no
  // music and was not embedded, while the OGG was playing.
  assert.equal(info.playing, true, 'a playing streamed track counts as playing');
  assert.equal(info.track, 'MUSIC/LEVEL2.OGG', 'the playing track is named');
  assert.equal(info.hasMusicAssets, true, 'a streamed music asset is a music asset');
});

test('a MAPINFO level that declares silence is reported, not a crash', () => {
  const assets = [{ id: 'music_D_A', name: 'D_A', kind: 'music', format: 'midi', src: 'data:audio/midi;base64,TVRoZA==' }];
  const resolution = resolveMusicAsset(assets, 'MAP01', '');
  assert.equal(resolution.reason, 'silent');
  assert.equal(resolution.asset, null);
  assert.doesNotThrow(() => musicReport('MAP01', resolution));
  const report = musicReport('MAP01', resolution);
  assert.match(report, /MAP01/);
  assert.match(report, /silen/i);
  // The same declaration through the real import path: a game whose MAPINFO says
  // `music = ""` used to abort with "Cannot read properties of null (reading 'name')".
  const routes = parseLevelRoutes(['map MAP01 "Silent"\n{\n  music = ""\n}\nmap MAP02 "Loud"\n{\n  music = "D_A"\n}\n']);
  const level = () => {
    const project = createProject();
    project.assets = structuredClone(assets);
    project.environment = { ...project.environment, music: 'D_A', musicAsset: 'music_D_A' };
    validateProject(project);
    return project;
  };
  const warnings = new Set();
  let game;
  assert.doesNotThrow(() => {
    game = assembleGameLevels([
      { id: 'MAP01', name: 'Silent', project: level(), warnings: [] },
      { id: 'MAP02', name: 'Loud', project: level(), warnings: [] },
    ], 'MAP01', 'Silence test', routes);
  });
  // The declared level still gets its track; the silent one is explained.
  const loud = game.project.game.levels.find(entry => entry.id === 'MAP02');
  assert.equal(loud.data.environment.musicAsset, game.project.assets.find(asset => asset.name === 'D_A')?.id);
  assert.ok(game.warnings.some(warning => /MAP01/.test(warning) && /silen/i.test(warning)),
    `the silence is explained: ${game.warnings.join(' | ')}`);
});

test('a music request that names a streamed track by its lump plays that track', async () => {
  // A PK3 stores a soundtrack as `music/level2.ogg`, while MAPINFO and ACS name the lump without
  // its folder or extension — the importer's own resolver matches both spellings. The runtime
  // matched only the full asset name, so `SetMusic("LEVEL2")` found nothing and the unconditional
  // streamed fallback left the previous track playing.
  const project = createProject();
  project.assets = [
    { id: 'snd_intro', name: 'MUSIC/INTRO.OGG', kind: 'sound', music: true, src: OGG },
    { id: 'snd_level2', name: 'MUSIC/LEVEL2.OGG', kind: 'sound', music: true, src: 'data:audio/ogg;base64,bGV2ZWwy' },
  ];
  project.environment = { ...project.environment, music: 'MUSIC/INTRO.OGG', musicAsset: 'snd_intro' };
  validateProject(project);
  const decoded = [];
  class LoadContext {
    constructor() { this.destination = {}; this.currentTime = 0; this.sampleRate = 8000; }
    decodeAudioData(buffer) { decoded.push(Buffer.from(buffer).toString('latin1')); return Promise.resolve({ duration: 10 }); }
    createGain() { return { gain: { value: 1, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
    createBufferSource() { return { buffer: null, loop: false, connect() {}, disconnect() {}, stop() {}, start() {} }; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }
  const errors = [];
  const player = createAudioPlayer(project, message => errors.push(message), LoadContext);
  player.update(playingState());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(decoded, ['level2'], 'the declared streamed track plays first');
  player.update(playingState({ musicRequest: { name: 'LEVEL2' } }));
  await new Promise(resolve => setImmediate(resolve));
  const info = player.musicInfo();
  player.dispose();
  assert.deepEqual(errors, []);
  assert.equal(info.track, 'MUSIC/LEVEL2.OGG', `the requested lump is playing, not ${info.track}`);
  assert.equal(decoded.length, 2, 'the requested lump was decoded');
});

/** A tiny in-memory WAD whose only lump is a MAPINFO text, for the single-map import path. */
function mapInfoWad(text) {
  const bytes = new TextEncoder().encode(text);
  return { buffer: bytes.buffer, lumps: [{ name: 'MAPINFO', start: 0, size: bytes.length }] };
}

test('a level that declares silence does not inherit the map\'s default track', () => {
  const assets = [{ id: 'music_D_A', name: 'D_A', kind: 'music', format: 'midi', src: 'data:audio/midi;base64,TVRoZA==' }];
  // The per-map project carries the track its own import resolved, exactly as `importWadMap`
  // leaves it before the game is assembled.
  const data = { environment: { sky: '#000000', music: 'D_A', musicAsset: 'music_D_A' } };
  const warnings = new Set();
  applyLevelMusic(data, 'MAP01', '', assets, warnings);
  assert.equal(data.environment.music, undefined, 'the inherited track is cleared');
  assert.equal(data.environment.musicAsset, undefined, 'the inherited asset is cleared');
  assert.equal(data.environment.sky, '#000000', 'the rest of the environment is kept');
  assert.ok([...warnings].some(warning => /MAP01/.test(warning) && /silen/i.test(warning)), 'silence is explained');
  // Neighbour: a level that declares nothing still gets the reported placeholder.
  const neighbour = { environment: { sky: '#000000' } };
  applyLevelMusic(neighbour, 'MAP01', null, assets, new Set());
  assert.equal(neighbour.environment.musicAsset, 'music_D_A', 'an undeclared level still gets a track');
});

test('a single-map MAPINFO music = "" stays silent instead of taking a placeholder', () => {
  const wad = mapInfoWad('map MAP01 "Silent"\n{\n  music = ""\n}\nmap MAP02 "Loud"\n{\n  music = "D_A"\n}\n');
  assert.equal(mapInfoMusic(wad, 'MAP01'), '', 'a declared empty name is silence, not "not declared"');
  assert.equal(mapInfoMusic(wad, 'MAP02'), 'D_A', 'a declared track is still read');
  assert.equal(mapInfoMusic(wad, 'MAP03'), null, 'a map with no block is not declared');
  const assets = [{ id: 'music_D_A', name: 'D_A', kind: 'music', format: 'midi', src: 'data:audio/midi;base64,TVRoZA==' }];
  assert.equal(resolveMusicAsset(assets, 'MAP01', mapInfoMusic(wad, 'MAP01')).reason, 'silent',
    'the single-map import therefore asks for silence rather than resolving a placeholder');
  // The import's own next two steps: no environment track, and a report instead of silence on the
  // placeholder path.
  const data = { environment: { sky: '#000000' } };
  const warnings = new Set();
  applyLevelMusic(data, 'MAP01', mapInfoMusic(wad, 'MAP01'), assets, warnings);
  assert.equal(data.environment.musicAsset, undefined, 'the single-map level stays silent');
  assert.equal(data.environment.music, undefined);
  assert.ok([...warnings].some(warning => /silen/i.test(warning)), 'the silence is reported, not silent');
});

test('a level with no music request does not take the first streamed track', async () => {
  const silent = createProject();
  silent.assets = [
    { id: 'snd_intro', name: 'MUSIC/INTRO.OGG', kind: 'sound', music: true, src: OGG },
    { id: 'snd_level2', name: 'MUSIC/LEVEL2.OGG', kind: 'sound', music: true, src: OGG },
  ];
  validateProject(silent);
  const silentContext = new StreamContext();
  const silentPlayer = createAudioPlayer(silent, () => {}, StreamContext, silentContext);
  silentPlayer.update(playingState());
  await new Promise(resolve => setImmediate(resolve));
  const silentInfo = silentPlayer.musicInfo();
  silentPlayer.dispose();
  assert.equal(silentContext.started, 0, 'silence is not overridden by the first streamed track');
  assert.equal(silentInfo.playing, false);
  // An empty declared name is silence too.
  const named = createProject();
  named.assets = [{ id: 'snd_intro', name: 'MUSIC/INTRO.OGG', kind: 'sound', music: true, src: OGG }];
  named.environment = { ...named.environment, music: '' };
  validateProject(named);
  const namedContext = new StreamContext();
  const namedPlayer = createAudioPlayer(named, () => {}, StreamContext, namedContext);
  namedPlayer.update(playingState());
  await new Promise(resolve => setImmediate(resolve));
  namedPlayer.dispose();
  assert.equal(namedContext.started, 0, '`music: ""` asks for silence');
  // Neighbour: a level that names its streamed track still plays it.
  const loud = createProject();
  loud.assets = [{ id: 'snd_intro', name: 'MUSIC/INTRO.OGG', kind: 'sound', music: true, src: OGG }];
  loud.environment = { ...loud.environment, music: 'MUSIC/INTRO.OGG', musicAsset: 'snd_intro' };
  validateProject(loud);
  const loudContext = new StreamContext();
  const loudPlayer = createAudioPlayer(loud, () => {}, StreamContext, loudContext);
  loudPlayer.update(playingState());
  await new Promise(resolve => setImmediate(resolve));
  loudPlayer.dispose();
  assert.equal(loudContext.started, 1, 'a declared streamed track still plays');
});

test('a sound that cannot be decoded is decoded once, not on every play', async () => {
  const project = createProject();
  project.assets = [{ id: 's1', name: 'DSPISTOL', kind: 'sound', src: WAV }];
  validateProject(project);
  let decodes = 0;
  class BrokenContext {
    destination = {};
    resume() { return Promise.resolve(); }
    decodeAudioData() { decodes++; return Promise.reject(new Error('malformed PCM')); }
    createGain() { return { gain: { value: 0, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
    createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {} }; }
    createPanner() { return { connect() {}, disconnect() {}, setPosition() {} }; }
    close() { return Promise.resolve(); }
  }
  const errors = [];
  const player = createAudioPlayer(project, message => errors.push(message), BrokenContext);
  const state = playingState();
  for (let play = 0; play < 3; play++) {
    state.sounds.push({ name: 'DSPISTOL', volume: 1 });
    player.update(state);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  }
  player.dispose();
  assert.equal(errors.length, 1, `one report: ${errors.join(' | ')}`);
  assert.equal(decodes, 1, `the known-bad asset is not re-decoded per play (${decodes} decodes)`);
});

test('a world sound that cannot be decoded is decoded once, not on every frame', async () => {
  const project = createProject();
  project.assets = [{ id: 's1', name: 'DSAMBIENT', kind: 'sound', src: WAV }];
  validateProject(project);
  let decodes = 0;
  class BrokenContext {
    constructor() { this.destination = {}; this.sampleRate = 8000; this.currentTime = 0; this.listener = { setPosition() {}, setOrientation() {} }; }
    resume() { return Promise.resolve(); }
    decodeAudioData() { decodes++; return Promise.reject(new Error('malformed PCM')); }
    createGain() { return { gain: { value: 0, setValueAtTime() {} }, connect() {}, disconnect() {} }; }
    createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {} }; }
    createPanner() { return { connect() {}, disconnect() {}, setPosition() {} }; }
    close() { return Promise.resolve(); }
  }
  const errors = [];
  const player = createAudioPlayer(project, message => errors.push(message), BrokenContext);
  const entity = { id: 'speaker', name: 'Speaker', x: 64, y: 0, z: 0,
    sound: { assetId: 's1', autoplay: true, loop: true, volume: 1, radius: 512 } };
  const state = playingState({ entities: [entity] });
  for (let frame = 0; frame < 3; frame++) {
    player.update(state);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  }
  player.dispose();
  assert.equal(errors.length, 1, `one report: ${errors.join(' | ')}`);
  assert.equal(decodes, 1, `the known-bad asset is not re-decoded per frame (${decodes} decodes)`);
});

test('a finished music note disconnects its gain from the destination', () => {
  const destination = { connect() {}, disconnect() {} };
  const gains = [], sources = [];
  const node = (extra = {}) => ({ connectedTo: new Set(), connect(target) { this.connectedTo.add(target); },
    disconnect() {}, start() {}, stop() {}, ...extra });
  const context = {
    currentTime: 0, sampleRate: 8000,
    createGain() {
      const gain = node({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, value: 1 }, disconnected: false });
      gain.disconnect = () => { gain.disconnected = true; };
      gains.push(gain);
      return gain;
    },
    createOscillator() { const source = node({ type: 'sine', frequency: { value: 0 }, detune: { value: 0 }, onended: null }); sources.push(source); return source; },
    createBufferSource() { const source = node({ buffer: null, onended: null }); sources.push(source); return source; },
    createBuffer() { return { getChannelData: () => new Float32Array(8) }; },
    createBiquadFilter() { return node({ type: 'bandpass', frequency: { value: 0 }, Q: { value: 1 } }); },
  };
  const scheduler = createMusicScheduler(context, { destination });
  const notes = [
    { time: 0, note: 60, duration: .4, velocity: .6, family: 'piano', drum: false },
    { time: .1, note: 64, duration: .4, velocity: .6, family: 'brass', drum: false },
    { time: .2, note: 38, duration: .4, velocity: .8, family: 'percussive', drum: true },
  ];
  assert.equal(scheduler.start({ seconds: 2, notes }), true);
  assert.ok(sources.length >= notes.length, 'every note scheduled a source');
  const mixed = gains.filter(gain => gain.connectedTo.has(destination));
  assert.equal(mixed.length, notes.length, 'every note has one gain on the destination');
  for (const source of sources) source.onended?.();
  scheduler.dispose();
  assert.deepEqual(mixed.map(gain => gain.disconnected), notes.map(() => true),
    'every finished note is released from the destination, so a looping score cannot grow the graph');
});
