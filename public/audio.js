import { parseMusic } from '../shared/music.js';
import { soundCandidates, soundTable, VANILLA_SOUNDS } from '../shared/sndinfo.js';
import { createMusicScheduler, musicBytes } from './music-player.js';

/** Doom's default `$rolloff`: full volume within 200 units, silent past 1200. */
const SFX_NEAR = 200;
const SFX_FAR = 1200;

/**
 * Doom's distance attenuation, as `s_sound.cpp` computes it.
 *
 * An effect is at full volume inside 200 units and fades to nothing at 1200, on the `(10^v - 1)/9`
 * curve rather than a straight line, and the distance is the real 3D one — a sound 5000 units
 * overhead used to be as loud as one at the player's feet.
 */
const effectGain = distance => {
  if (!(distance > 0)) return 1;
  if (distance <= SFX_NEAR) return 1;
  if (distance >= SFX_FAR) return 0;
  const v = (SFX_FAR - distance) / 1000;
  return (Math.pow(10, v) - 1) / 9;
};

/**
 * The lump name a streamed music path stands for: `music/d_runin.ogg` is the lump `D_RUNIN`.
 *
 * MAPINFO and ACS name the lump, the PK3 keeps the file path, and `resolveMusicAsset` already
 * matches the two; the player has to agree or a request selects the wrong track.
 */
function musicLumpName(name) {
  return String(name ?? '').toUpperCase().split(/[\\/]/).pop().replace(/\.(?:ogg|mp3|wav|flac|mus|mid|midi)$/i, '');
}

function bytesFromDataUri(src) {
  const comma = src.indexOf(',');
  if (comma < 0) throw new Error('Embedded sound data is malformed');
  const binary = atob(src.slice(comma + 1));
  return Uint8Array.from(binary, char => char.charCodeAt(0)).buffer;
}

function setAudioPosition(param, value, context) {
  if (param?.setValueAtTime) param.setValueAtTime(value, context.currentTime);
  else if (param) param.value = value;
}

/**
 * Puts a panner (or the listener) at a place in the level.
 *
 * Both the looping world sounds and the one-shot effects need it, and the one-shot path used to
 * call a copy that only existed inside the other closure: every positioned effect — a monster
 * firing, a door, a pickup — threw `positionNode is not defined` and was dropped.
 */
function positionNode(context, node, x, y, z) {
  if (!node) return;
  if (node.positionX) {
    setAudioPosition(node.positionX, x, context);
    setAudioPosition(node.positionY, y, context);
    setAudioPosition(node.positionZ, z, context);
  } else node.setPosition?.(x, y, z);
}

/** Positional looping sources for sound components on ordinary project entities. */
export function createEntityAudioRuntime(project, context, destination, onError = () => {}) {
  const soundAssets = new Map((project.assets || []).filter(asset => asset.kind === 'sound').map(asset => [asset.id, asset]));
  const decoded = new Map(), failed = new Set(), voices = new Map(), reported = new Set();
  let disposed = false;
  let latestState = null;

  const reportOnce = (key, error) => {
    if (reported.has(key) || disposed) return;
    reported.add(key);
    onError(new Error(`World sound: ${error.message}`));
  };
  const load = asset => {
    // A failure is remembered: an undecodable asset used to be re-read and re-decoded on every
    // frame the source stayed in range, which is the whole game loop for a looping ambience.
    if (failed.has(asset.id)) return Promise.resolve(null);
    if (!decoded.has(asset.id)) {
      decoded.set(asset.id, Promise.resolve().then(() => context.decodeAudioData(bytesFromDataUri(asset.src)))
        .catch(error => { decoded.delete(asset.id); failed.add(asset.id); throw error; }));
    }
    return decoded.get(asset.id);
  };
  const stop = (entry, preservePosition = false) => {
    if (!entry?.source) return;
    const source = entry.source;
    if (preservePosition && entry.buffer && Number.isFinite(entry.startedAt)) {
      const elapsed = Math.max(0, context.currentTime - entry.startedAt);
      entry.offset = source.loop && entry.buffer.duration > 0
        ? (entry.offset + elapsed) % entry.buffer.duration
        : Math.min(entry.buffer.duration || 0, entry.offset + elapsed);
    }
    entry.source = null;
    source.onended = null;
    try { source.stop(); } catch { /* a source can end between frames */ }
    try { source.disconnect(); } catch { /* already disconnected */ }
    try { entry.panner?.disconnect(); } catch { /* already disconnected */ }
    try { entry.gain?.disconnect(); } catch { /* already disconnected */ }
    entry.panner = entry.gain = null;
  };
  /** The direction the player faces, so a panner puts a sound on the right side of them. */
  const orientListener = (listener, player) => {
    if (!listener || !player) return;
    const yaw = Number(player.angle) || 0, pitch = Number(player.pitch) || 0;
    const flat = Math.cos(pitch);
    const forward = [Math.cos(yaw) * flat, Math.sin(pitch), Math.sin(yaw) * flat];
    if (listener.forwardX) {
      setAudioPosition(listener.forwardX, forward[0], context);
      setAudioPosition(listener.forwardY, forward[1], context);
      setAudioPosition(listener.forwardZ, forward[2], context);
      setAudioPosition(listener.upX, 0, context);
      setAudioPosition(listener.upY, 1, context);
      setAudioPosition(listener.upZ, 0, context);
    } else listener.setOrientation?.(...forward, 0, 1, 0);
  };
  const update = state => {
    if (disposed) return;
    latestState = state;
    const active = state.gameScreen === 'playing' || state.ambientWorld;
    const player = state.player || {};
    const listener = context.listener;
    positionNode(context, listener, player.x || 0, player.z || 0, player.y || 0);
    // Only the position used to be written, so the listener kept the spec default `(0,0,-1)` and
    // every panned sound was rotated by the player's yaw — correct only when facing south.
    orientListener(listener, player);
    const seen = new Set();
    for (const entity of state.entities || []) {
      const sound = entity.sound;
      if (!sound?.autoplay) continue;
      seen.add(entity.id);
      let entry = voices.get(entity.id);
      if (!entry || entry.assetId !== sound.assetId) {
        stop(entry);
        entry = { assetId: sound.assetId, source: null, panner: null, gain: null, finished: false, offset: 0 };
        voices.set(entity.id, entry);
      }
      const asset = soundAssets.get(sound.assetId);
      if (!asset) {
        reportOnce(`${entity.id}:asset`, new Error(sound.assetId ? `sound asset ${sound.assetId} is missing` : `no sound asset is assigned to ${entity.name || entity.id}`));
        continue;
      }
      const radius = Math.max(1, Number(sound.radius) || 1024);
      const dx = (entity.x || 0) - (player.x || 0);
      const dy = (entity.y || 0) - (player.y || 0);
      const dz = (entity.z ?? entity.elevation ?? 0) - (player.z || 0);
      const distance = Math.hypot(dx, dy, dz);
      if (!active || distance >= radius) {
        stop(entry, true);
        continue;
      }
      const attenuation = Math.max(0, 1 - distance / radius);
      if (entry.source) {
        if (entry.gain) setAudioPosition(entry.gain.gain, (Number.isFinite(Number(sound.volume)) ? Number(sound.volume) : 1) * attenuation, context);
        positionNode(context, entry.panner, entity.x || 0, entity.z ?? entity.elevation ?? 0, entity.y || 0);
        continue;
      }
      if (entry.finished) continue;
      load(asset).then(buffer => {
        if (disposed || !buffer || entry.source || voices.get(entity.id) !== entry) return;
        const current = (latestState?.entities || []).find(item => item.id === entity.id);
        if (!current?.sound?.autoplay || !(latestState.gameScreen === 'playing' || latestState.ambientWorld)) return;
        const currentPlayer = latestState.player || {};
        const currentRadius = Math.max(1, Number(current.sound.radius) || 1024);
        if (Math.hypot((current.x || 0) - (currentPlayer.x || 0), (current.y || 0) - (currentPlayer.y || 0),
          (current.z ?? current.elevation ?? 0) - (currentPlayer.z || 0)) >= currentRadius) return;
        const source = context.createBufferSource();
        const gain = context.createGain();
        const panner = context.createPanner?.() || null;
        source.buffer = buffer;
        source.loop = current.sound.loop !== false;
        entry.buffer = buffer;
        gain.gain.value = (Number.isFinite(Number(current.sound.volume)) ? Number(current.sound.volume) : 1) *
          Math.max(0, 1 - Math.hypot((current.x || 0) - (currentPlayer.x || 0), (current.y || 0) - (currentPlayer.y || 0),
            (current.z ?? current.elevation ?? 0) - (currentPlayer.z || 0)) / currentRadius);
        if (panner) {
          panner.panningModel = 'HRTF';
          panner.distanceModel = 'linear';
          panner.refDistance = 1;
          panner.maxDistance = currentRadius;
          panner.rolloffFactor = 0;
          positionNode(context, panner, current.x || 0, current.z ?? current.elevation ?? 0, current.y || 0);
          source.connect(panner);
          panner.connect(gain);
        } else source.connect(gain);
        gain.connect(destination);
        entry.source = source; entry.panner = panner; entry.gain = gain;
        source.onended = () => {
          if (entry.source !== source) return;
          entry.source = null;
          entry.offset = source.loop ? 0 : (buffer.duration || 0);
          entry.finished = !source.loop;
          try { source.disconnect(); panner?.disconnect(); gain.disconnect(); } catch { /* already disconnected */ }
        };
        try {
          entry.startedAt = context.currentTime;
          source.start(0, entry.offset);
        } catch (error) { stop(entry); entry.finished = true; reportOnce(`${entity.id}:start`, error); }
      }).catch(error => reportOnce(`${entity.id}:decode`, new Error(`${asset.name}: ${error.message}`)));
    }
    for (const [id, entry] of voices) {
      if (seen.has(id)) continue;
      stop(entry);
      voices.delete(id);
    }
  };
  return {
    update,
    dispose() {
      disposed = true;
      for (const entry of voices.values()) stop(entry);
      voices.clear(); decoded.clear();
    },
    get activeSources() { return [...voices.values()].filter(entry => entry.source).length; },
  };
}

export function createAudioPlayer(project, onError, AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext, existingContext) {
  if (!AudioContextClass && !existingContext) throw new Error('Web Audio is unavailable in this browser');
  const context = existingContext || new AudioContextClass();
  // Sound assets are matched case-insensitively: WAD lumps are upper case,
  // DECORATE and ACS name them in lower case, and a mod may do either.
  const assets = new Map(project.assets.filter(asset => asset.kind === 'sound').map(asset => [asset.name.toUpperCase(), asset]));
  // The game's own SNDINFO wins, but the built-in vanilla table is always merged
  // in: a project imported before SNDINFO support still resolves `grunt/sight`.
  const aliases = soundTable(VANILLA_SOUNDS, project.soundAliases);
  const missing = new Set(), buffers = new Map(), voices = new Set();
  const decodeFailed = new Set();
  const master = context.createGain(); master.connect(context.destination);
  const musicGain = context.createGain(); musicGain.connect(context.destination);
  let disposed = false;
  const report = error => { if (!disposed) onError(`Audio: ${error.message}`); };
  const entityAudio = createEntityAudioRuntime(project, context, master, report);
  let music = null, musicName = null, musicScore = null, musicStarted = false;
  let musicRequested = null, musicTrack = null, musicError = null, musicVolume = 1;
  let reportedOverflow = false;
  const resume = () => {
    if (disposed) return;
    return context.resume().catch(report);
  };
  // Called from the Play click before asynchronous renderer loading.
  resume();
  const musicScheduler = createMusicScheduler(context, { destination: musicGain, onError: report });
  /**
   * Resolves a logical name (`grunt/sight`) or lump name (`dspistol`) to an asset.
   * A `$random` group is a list, so the first member that actually exists wins.
   */
  function assetFor(name) {
    const key = String(name ?? '').toUpperCase();
    const options = [], seen = new Set();
    for (const candidate of soundCandidates(key, aliases)) {
      const asset = assets.get(candidate.toUpperCase());
      if (!asset || seen.has(asset.id)) continue;
      seen.add(asset.id);
      options.push(asset);
    }
    if (!options.length) return null;
    // A `$random` group is a set of alternatives, not a priority list: GZDoom rolls one per play
    // (`pr_randsound`, `s_doomsound.cpp`). Taking the first that exists made every monster's sight,
    // pain and death sound the same lump for the whole session — the group was only a lookup order.
    return options.length === 1 ? options[0] : options[Math.floor(Math.random() * options.length)];
  }
  function load(name) {
    const asset = assetFor(name);
    if (!asset) {
      // One report per missing name: a monster that cannot find its sight sound
      // would otherwise repeat the same message on every encounter.
      if (!missing.has(name)) {
        missing.add(name);
        return Promise.reject(new Error(`Unknown embedded sound: ${name}`));
      }
      return Promise.resolve(null);
    }
    if (!buffers.has(asset.id)) {
      // A sound already known to be undecodable is not read again for every play: an effect
      // played every tick used to base64-decode and re-decode a broken asset 35 times a second.
      if (decodeFailed.has(asset.id)) return Promise.resolve(null);
      // An asset whose bytes could not be read keeps its plain URL (`data/sound/x.wav`), which is
      // not base64: decoding it here threw inside the frame loop and quit the level, where the
      // promise below is the place a missing sound is reported and skipped.
      let bytes = null;
      try { bytes = bytesFromDataUri(asset.src); }
      catch (error) {
        if (!decodeFailed.has(asset.id)) {
          decodeFailed.add(asset.id);
          report(new Error(`${asset.name}: ${error.message}`));
        }
        return Promise.resolve(null);
      }
      buffers.set(asset.id, context.decodeAudioData(bytes).then(undefined, error => {
        // A corrupt or unsupported sound must not flood the log on every play:
        // report once per asset, then stay silent like a missing name does.
        buffers.delete(asset.id);
        if (!decodeFailed.has(asset.id)) {
          decodeFailed.add(asset.id);
          report(new Error(`${asset.name}: ${error.message}`));
        }
        return null;
      }));
    }
    return buffers.get(asset.id);
  }
  return {
    resume,
    /** Diagnostics for the editor status line: is a soundtrack embedded and playing? */
    musicInfo() {
      // A streamed PK3 track (`kind: 'sound', music: true`) is a soundtrack the player can hear,
      // so it is reported as one: before, only a synthesized score counted, and a game whose
      // music was an embedded OGG was told it had no music and that its track was not embedded
      // while the track played.
      const streamed = !disposed && Boolean(music) && Boolean(musicName);
      return { requested: musicRequested, track: musicTrack || musicName,
        playing: streamed || (Boolean(musicScore) && musicScheduler.playing),
        hasMusicAssets: project.assets.some(asset => asset.kind === 'music' || (asset.kind === 'sound' && asset.music === true)),
        error: musicError, volume: musicVolume };
    },
    update(state) {
      // The overall sound level is an engine tweak: it scales every effect and the
      // soundtrack on top of their own volumes, and it is remembered per browser.
      const level = Number(state.settings?.masterVolume ?? 1);
      const overall = Number.isFinite(level) ? Math.min(Math.max(level, 0), 1) : 1;
      master.gain.value = state.settings?.muted ? 0 : (state.settings?.volume ?? 1) * overall;
      // `SetMusicVolume` is a scale the level's own scripts put on the music channel, so it
      // multiplies the player's slider instead of replacing it; with no call it is 1.
      const musicScale = Math.max(0, Math.min(1, Number(state.musicScale ?? 1) || 0));
      musicVolume = (state.settings?.musicVolume ?? .5) * overall * musicScale;
      musicGain.gain.value = state.settings?.muted ? 0 : musicVolume;
      entityAudio.update(state);
      // ACS `SetMusic` asks the level to change track; the request wins over the level's default
      // for the rest of the session.
      let backToDefault = false;
      if (state.musicRequest?.name) {
        const name = String(state.musicRequest.name);
        state.musicRequest = null;
        // `"*"` means "the level's own music again" — the ZDoom wiki's way to end a boss track.
        // Storing the star as the request left it shadowing the default for good, so the fight
        // music played on and the level's theme never came back.
        backToDefault = name === '*';
        const wanted = backToDefault ? null : name;
        // GZDoom's `S_ChangeMusic` returns early when the name it is given is the one already
        // playing (`CompareNoCase`), so asking for the current track again — or spelling it in
        // another case — must not restart it from the first bar. This test was case-sensitive
        // while the lookup below is deliberately not.
        const playingNames = [musicRequested, musicTrack, musicName].filter(value => typeof value === 'string');
        const same = wanted !== null && playingNames.some(value =>
          value.toLowerCase() === wanted.toLowerCase() || musicLumpName(value) === musicLumpName(wanted));
        if (!same) { musicStarted = false; musicRequested = wanted; }
      }
      const requested = musicRequested || project.environment?.musicAsset || project.environment?.music;
      musicRequested ??= requested || null;
      // GZDoom compares music names case-insensitively (`mus_playing.name.CompareNoCase`) and so
      // does the sound lookup above; a case-sensitive test here let `SetMusic("d_test")` leave the
      // previous track playing with no error at all.
      // A streamed PK3 track is stored as `music/d_runin.ogg`, while MAPINFO and ACS name the lump
      // without its folder or extension. The import-time resolver already matches both spellings;
      // without the same rule here `SetMusic("D_RUNIN")` found nothing and the previous track kept
      // playing under the new request.
      const requestedLump = musicLumpName(requested);
      const sameName = asset => typeof requested === 'string' && requested.length > 0 &&
        (String(asset.id).toLowerCase() === requested.toLowerCase() ||
          String(asset.name ?? '').toLowerCase() === requested.toLowerCase() ||
          asset.kind === 'sound' && Boolean(requestedLump) && musicLumpName(asset.name) === requestedLump);
      // The unnamed fallback is for a project whose declared name no longer resolves: its imported
      // streamed soundtrack still plays instead of the level going silent. With no request at all
      // the level declared no music (or `music = ""`), and picking the first track would override
      // that silence with whatever the game imported first.
      const requestedTrack = typeof requested === 'string' && requested.length > 0;
      const track = project.assets.find(asset => asset.kind === 'music' && sameName(asset)) ||
        project.assets.find(asset => asset.kind === 'sound' && asset.music && sameName(asset)) ||
        (requestedTrack ? project.assets.find(asset => asset.kind === 'sound' && asset.music) : null);
      // `SetMusic("*")` on a level that declares no music means silence, so the track a script
      // asked for earlier stops instead of playing on with nothing asking for it.
      if (backToDefault && !track) {
        music?.stop(); music?.disconnect(); music = null; musicName = null;
        musicScheduler.stop(); musicScore = null; musicTrack = null; musicStarted = false;
      }
      if (track && track.kind === 'music' && !musicStarted) {
        musicStarted = true;
        // An embedded WAV/OGG/MP3 track replaced by a MIDI/MUS track must not keep
        // playing underneath the synthesized score.
        music?.stop(); music?.disconnect(); music = null; musicName = null;
        try {
          musicScore = parseMusic(musicBytes(track), track.name);
          musicTrack = track.name;
          if (musicScheduler.start(musicScore)) musicError = null;
          else { musicScore = null; musicError = 'the score has no playable notes'; }
        } catch (error) { musicError = error.message; report(new Error(`Music ${track.name}: ${error.message}`)); }
        return;
      }
      if (track && track.kind === 'sound' && musicName !== track.name) {
        const name = track.name;
        musicName = name;
        // Replacing a synthesized MIDI/MUS score with a streamed track must stop the
        // synthesizer, not layer the two soundtracks (and clears the stale identity).
        musicScheduler.stop();
        musicScore = null; musicTrack = null;
        load(name).then(buffer => {
          // A slower earlier request must not start over the track chosen since: decoding is
          // asynchronous, so both loads can be in flight at once.
          if (disposed || musicName !== name) return;
          // Replacing the previous embedded track stops it rather than layering it.
          music?.stop(); music?.disconnect(); music = null;
          // A track that cannot be decoded has nothing to start: the track it replaced must not
          // keep playing under the new name, and the status line needs the reason.
          if (!buffer) { musicError = `${name} could not be decoded`; return; }
          const source = context.createBufferSource();
          source.buffer = buffer; source.loop = true; source.connect(musicGain);
          try { source.start(); } catch (error) { musicError = error.message; try { source.disconnect(); } catch { /* already gone */ } report(error); return; }
          music = source; musicError = null;
        }).catch(report);
      }
      if (state.soundOverflow) {
        if (!reportedOverflow) { report(new Error('Sound event limit reached; excess effects were skipped to keep gameplay running')); reportedOverflow = true; }
        state.soundOverflow = 0;
      }
      for (const event of state.sounds.splice(0)) {
        // A sound carries its place as `position` (`saySound` in the actor runtime) or as plain
        // `x`/`y` (a combat event). Reading only `x`/`y` left every monster sound — sight, pain,
        // death, every attack — at full volume from anywhere on the map.
        const at = event.position || (event.x === undefined ? null : event);
        const attenuation = at === null ? 1 : effectGain(Math.hypot(
          at.x - (state.player.x || 0), at.y - (state.player.y || 0), (at.z || 0) - (state.player.z || 0)));
        if (!attenuation) continue;
        load(event.name).then(buffer => {
          if (disposed || !buffer) return;
          if (voices.size >= 32) {
            const oldest = voices.values().next().value;
            oldest.stop(); voices.delete(oldest);
          }
          const source = context.createBufferSource(), gain = context.createGain();
          source.buffer = buffer; gain.gain.value = event.volume * attenuation;
          // A sound with a place is panned there; the distance response is the gain above, so the
          // panner does no attenuating of its own (`rolloffFactor 0`). Without it a monster firing
          // from the left was identical to one firing from the right.
          let panner = null;
          if (at !== null) panner = context.createPanner?.() || null;
          if (panner) {
            panner.panningModel = 'equalpower';
            panner.distanceModel = 'linear';
            panner.rolloffFactor = 0;
            panner.refDistance = 1;
            panner.maxDistance = 1e6;
            positionNode(context, panner, at.x, at.z || 0, at.y);
            source.connect(gain); gain.connect(panner); panner.connect(master);
          } else {
            source.connect(gain); gain.connect(master);
          }
          source.onended = () => {
            voices.delete(source);
            try { source.disconnect(); gain.disconnect(); panner?.disconnect(); } catch { /* already gone */ }
          };
          voices.add(source); source.start();
        }).catch(report);
      }
    },
    dispose() {
      disposed = true;
      musicScheduler.dispose();
      entityAudio.dispose();
      music?.stop(); music?.disconnect(); music = null; musicName = null;
      master.disconnect(); musicGain.disconnect();
      for (const source of voices) source.stop();
      voices.clear(); buffers.clear();
      // A shared (primed) context outlives one preview, so only close our own.
      if (!existingContext) context.close().catch(error => onError(`Audio cleanup: ${error.message}`));
    },
  };
}
