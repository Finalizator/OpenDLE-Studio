// The exported game, opened from the folder a player actually unzips.
//
// The build is made right here, extracted to a scratch folder, and started the way its own launch
// script starts it: Electron on the build's `main.js`, which serves the game on loopback. Nothing
// of the editor is involved, so the licence gate and the studio window cannot colour the result.
//
// What is checked is what a player sees: the project's own main menu, the keyboard driving it, and
// — after starting a level — a status bar on screen, even when the 3D view cannot come up.

import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';
import { createProject } from '../../../shared/project.js';
import { brushGeometry } from '../../../shared/brushes.js';
import { ProjectStore } from '../../../server/store.js';
import { installDefaultHUD } from '../../../shared/hud.js';
import { installGameMenu } from '../../../shared/game-menu.js';
import { installFreeCameraScriptlet } from '../../../scriptlets/free-camera.js';
import { installFPSCounterScriptlet } from '../../../scriptlets/fps-counter.js';
import { createPortableBuild } from '../../../server/export-build.js';
import { gamePortFor } from '../../../server/game-port.js';
import { connect as netConnect } from 'node:net';
import { resolveDist } from '../../../server/electron-runtime.js';
import { connect } from '../cdp.mjs';
import { track } from '../lifecycle.mjs';
import { extraElectronArgs, freePort, visibleWindows, windowVisibilityArgs } from '../studio.mjs';

export const needsStudio = false;

const wait = ms => new Promise(done => setTimeout(done, ms));
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function unzip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error) { reject(error); return; }
      const files = new Map();
      zip.on('error', reject);
      zip.on('end', () => resolve(files));
      zip.on('entry', entry => {
        if (entry.fileName.endsWith('/')) { zip.readEntry(); return; }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) { reject(streamError); return; }
          const chunks = [];
          stream.on('error', reject);
          stream.on('data', chunk => chunks.push(chunk));
          stream.on('end', () => { files.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}

/** The campaign in the editor's library, or a small authored fixture when there is none. */
async function testProject() {
  try {
    const store = new ProjectStore(join(root, 'data', 'projects.json'));
    const project = store.snapshot().project;
    const levels = project.game?.levels || [];
    if (levels.length && (project.hud?.elements || []).length) return { project, source: 'library' };
  } catch { /* no library on this machine */ }
  const project = createProject();
  project.title = 'Exported Hall';
  // A project authored in the editor already has a HUD and menus. The first version of the player
  // called `installDefaultHUD` unconditionally, and that refuses a project that has a HUD — so every
  // real export failed with "HUD already exists". The fixture carries them for that reason.
  installDefaultHUD(project);
  installGameMenu(project);
  return { project, source: 'fixture' };
}

/**
 * Waits for the game to reach a state, and names the reason when it does not.
 *
 * The page draws its own error screen (`#fatal`) when a boot fails, and a player sees that screen
 * rather than a stuck loading bar — so a scenario waiting for the menu would sit out its own timeout
 * looking at the reason. This polls both and throws with the game's own words the moment it is there.
 */
export async function waitForGame(page, expression, { timeout = 30000, interval = 120, label = expression } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    const state = await page.evaluate(`(() => {
      const node = document.getElementById('fatal');
      if (node && !node.hidden) {
        return { fatal: {
          title: document.getElementById('fatal-title').textContent,
          message: document.getElementById('fatal-message').textContent,
          hint: document.getElementById('fatal-hint').textContent || '' } };
      }
      try { return { value: (${expression}) }; }
      catch (error) { return { error: String((error && error.message) || error) }; }
    })()`);
    if (state?.fatal) {
      const { title, message, hint } = state.fatal;
      throw new Error(`The game stopped on its error screen: ${title} — ${message}${hint ? ` (${hint})` : ''}`);
    }
    if (state?.error) throw new Error(`The game page threw while being read: ${state.error}`);
    if (state?.value) return state.value;
    last = state?.value ?? null;
    await wait(interval);
  }
  throw new Error(`Timed out after ${Math.round(timeout / 1000)} s waiting for ${label} (last value: ${JSON.stringify(last)})`);
}

/** Resolves once nothing is listening on the port, or after the deadline. */
function waitForPortFree(port, timeout) {
  const deadline = Date.now() + timeout;
  return new Promise(done => {
    const attempt = () => {
      const socket = netConnect({ port, host: '127.0.0.1' });
      const finish = free => {
        socket.destroy();
        if (free || Date.now() > deadline) done(free);
        else setTimeout(attempt, 120);
      };
      socket.once('connect', () => finish(false));
      socket.once('error', () => finish(true));
    };
    attempt();
  });
}

/** Run the build's own Electron main, exactly as its launch script does. */
async function launchPlayer(appDir, executable) {
  const port = await freePort();
  const env = { ...process.env };
  // VS Code exports this; the game window has to run as Electron, not as plain Node.
  delete env.ELECTRON_RUN_AS_NODE;
  const binary = executable;
  chmodSync(binary, 0o755);
  const child = track(spawn(binary, ['--automation-port', String(port), ...windowVisibilityArgs(), ...extraElectronArgs()],
    { cwd: appDir, stdio: ['ignore', 'pipe', 'pipe'], env }));
  const log = [];
  child.stdout?.on('data', chunk => log.push(String(chunk).trim()));
  child.stderr?.on('data', chunk => log.push(String(chunk).trim()));
  const exited = new Promise(done => child.once('exit', done));
  /**
   * Ends the window the way a player does, and waits for it.
   *
   * A browser writes its storage to disk asynchronously, so a killed process can lose the saves
   * written a second earlier — and the second launch must find the game's own port free, or it walks
   * to the next one and the saves are in a different origin.
   */
  const stop = async () => {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    await Promise.race([exited, wait(5000)]);
  };
  const closeGracefully = async () => {
    try { await page.evaluate('window.close()'); } catch { /* the page may already be gone */ }
    await Promise.race([exited, wait(8000)]);
    await stop();
  };
  try {
    const page = await connect(port, { timeout: 60000 });
    await page.send('Runtime.enable');
    await page.send('Inspector.enable').catch(() => {});
    await page.waitFor('typeof window.__game === "object"', { timeout: 60000, label: 'the game page' });
    // The window is the only one on screen; a hidden one gets no animation frames at all.
    await page.send('Page.bringToFront').catch(() => {});
    return { page, stop, closeGracefully, log: () => log.join('\n') };
  } catch (error) {
    error.message += `\n--- game output ---\n${log.join('\n').slice(-2000)}`;
    await stop();
    throw error;
  }
}

export async function run(context) {
  return runScenario(context, false);
}

export async function runScriptlets(context) {
  return runScenario(context, true);
}

async function runScenario(context, scriptletMode) {
  const steps = [];
  try {
    return await scenario(context, steps, scriptletMode);
  } catch (error) {
    // A CDP-level failure ("the connection closed") otherwise arrives with no idea how far the run
    // got, which is exactly the case where the trail matters.
    const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
    const events = (context.page?.events || []).map(event => event.method).filter(method => /Inspector|Runtime|Log/.test(method));
    const detached = (context.page?.events || []).filter(event => event.method === 'Inspector.detached');
    error.message += `\n${trail.join('\n') || '(no step completed)'}`
      + (detached.length ? `\ndetached: ${JSON.stringify(detached.map(event => event.params))}` : '')
      + `\nevents: ${events.slice(-8).join(', ')}`;
    throw error;
  }
}

async function scenario(_context, steps, scriptletMode = false) {
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };

  // The campaign open in the editor is the one worth testing: its HUD is an imported status bar,
  // its levels are real, and it is the project a bug report comes from. A machine with no library
  // falls back to a small authored fixture that carries a HUD and menus of its own — a project
  // without them never reached the export at all.
  const { project: library, source } = scriptletMode
    ? (() => {
      const project = createProject();
      project.title = 'Free Camera and FPS Counter';
      installDefaultHUD(project);
      installGameMenu(project);
      return { project, source: 'fixture' };
    })()
    : await testProject();
  // The build's title becomes its slug, its userData folder and its single-instance lock. A copy of
  // this game installed by the person using the machine would otherwise own both, so the window the
  // scenario starts would hand its arguments to that one and quit.
  const project = { ...library, title: `${library.title} (automation)` };
  if (scriptletMode) {
    installFreeCameraScriptlet(project);
    installFPSCounterScriptlet(project);
  }
  const fpsCounterScreen = project.fpsCounterScreenId;
  const fpsCounterText = project.fpsCounterElementIds?.[1];
  if (process.env.OPENDLE_AUTOMATION_REFERENCE_WATER === '1') {
    const active = project.game?.levels?.find(level => level.id === project.game.entry);
    if (!active || active.id !== project.game.active || !project.map.brushes?.length) {
      throw new Error('Reference-water export needs an active entry level with a brush');
    }
    const brush = structuredClone(project.map.brushes[0]);
    const face = brushGeometry(brush).faces.find(entry => entry.plane.normal[2] > 0.5);
    if (!face) throw new Error('The active brush has no upward face');
    brush.faces[face.index].shaderId = 'reference_water_export_test';
    project.shaders = [...(project.shaders || []), { id: 'reference_water_export_test', name: 'StillWaterPool export test',
      language: 'reference-water', water: 'still', uniforms: {} }];
    project.map = { ...project.map, brushes: [brush, ...project.map.brushes.slice(1)] };
    project.game = { ...project.game, levels: project.game.levels.map(level => level.id === active.id
      ? { ...level, data: { ...level.data, map: { ...level.data.map,
        brushes: [structuredClone(brush), ...(level.data.map.brushes || []).slice(1)] } } } : level) };
  }
  // A single-map project has no campaign: the game plays the root map and reports no level id, so
  // the checks that name a level only apply to a project that actually has levels.
  const campaign = Boolean(project.game?.levels?.length);
  const slug = project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'exported-hall';
  const classicBar = (project.hud?.elements || []).some(element => element.statusbar);
  // The finished game a person actually runs: its own Electron, its own server, no Node.js needed.
  const dist = await resolveDist({ target: 'linux' });
  const build = await createPortableBuild({ project, version: '0.0.1', platform: 'linux', runtime: 'bundled', electronDist: dist.directory, electronVersion: dist.version });
  const files = await unzip(await build.toBuffer());
  const appRoot = `${slug}/resources/app`;
  check('the build has the game page', files.has(`${appRoot}/index.html`),
    [...files.keys()].filter(name => name.endsWith('index.html')));
  check('the build has no editor', ![...files.keys()].some(name => /(^|\/)(app|style|scene-editor|project-autosave)\.(js|css)$/.test(name)),
    [...files.keys()].filter(name => name.endsWith('.js')).slice(0, 5));
  check('the build has the game server', files.has(`${appRoot}/server/game-serve.js`),
    [...files.keys()].filter(name => name.includes('game-serve.js')));
  check('the build has split data', files.has(`${appRoot}/data/project.json`),
    [...files.keys()].filter(name => name.includes('project.json')));
  check('the build includes reference water licences', files.has(`${appRoot}/licenses/threejs-water.txt`) &&
    files.has(`${appRoot}/licenses/clearwater.txt`));
  const manifest = JSON.parse(files.get(`${slug}/build.json`).toString('utf8'));
  check('the manifest names the app it starts', files.has(manifest.runtime?.application), manifest.runtime);
  const document = JSON.parse(files.get(`${appRoot}/data/project.json`).toString('utf8'));
  check('the document names its sections', typeof document.project === 'object' && document.format === 'project-folder', document.format);

  const scratch = mkdtempSync(join(tmpdir(), 'opendle-game-'));
  for (const [name, data] of files) {
    const target = join(scratch, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  // The renderer has no adapter here, so the start must give up quickly and carry on: this is the
  // same path a player's machine takes when its GPU stalls, just with a shorter deadline.
  const pageFile = join(scratch, appRoot, 'index.html');
  if (process.env.OPENDLE_AUTOMATION_REFERENCE_WATER !== '1') {
    writeFileSync(pageFile, readFileSync(pageFile, 'utf8')
      .replace('{"data":"data/"}', '{"data":"data/","previewTimeout":4000}'));
  }
  const player = await launchPlayer(join(scratch, slug), join(scratch, manifest.runtime.executable));
  const page = player.page;
  if (!visibleWindows()) check('hidden exported game is muted', player.log().includes('audio muted: true'), player.log().slice(-300));
  try {
    if (process.env.OPENDLE_AUTOMATION_REFERENCE_WATER === '1') {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: 640, height: 360, deviceScaleFactor: 1, mobile: false,
      });
    }
    // The game opens on **its own** main menu: the project's rows, drawn by the engine's HUD. There
    // is no player-made menu in the page, and no 3D renderer is needed to show the menu at all.
    const menu = await waitForGame(page, `(() => {
      const rows = [...document.querySelectorAll('#hud [role="button"]')];
      if (!rows.length) return null;
      return {
        rows: rows.length,
        labels: rows.slice(0, 6).map(row => (row.textContent || '').trim().slice(0, 30)),
        loading: document.getElementById('loading').hidden,
        domMenu: Boolean(document.getElementById('menu-buttons')),
        editor: Boolean(document.getElementById('editor-shell')) || Boolean(document.getElementById('license-dialog')),
      };
    })()`, { timeout: 30000, label: 'the game\'s own main menu' });
    check('the game boots into the engine\'s main menu', menu.rows >= 2, menu);
    check('the menu rows are the project\'s own', menu.labels.length >= 2, menu.labels);
    check('the menu is not a player-made overlay', menu.domMenu === false, menu);
    check('the editor is not in the page', menu.editor === false, menu);
    check('the loading overlay has gone', menu.loading === true, menu);
    // The engine splash is a real picture, not a mark drawn for the page, and it has to be in the
    // build: an exported game that shows a broken image looks unfinished.
    const splash = await page.evaluate(`(() => {
      const image = document.querySelector('#loading img');
      return image ? { src: image.getAttribute('src'), width: image.naturalWidth, height: image.naturalHeight } : null;
    })()`);
    check('the loading screen shows the engine splash', Boolean(splash) && splash.width > 0 && splash.height > 0, splash);

    // Keyboard is how a Doom menu is used: ArrowDown moves, and the focused row is a real row. The
    // HUD rebuilds its nodes as state changes, so the focus is read back with a wait rather than
    // immediately after the key.
    let focused = null;
    for (let attempt = 0; attempt < 3 && !focused; attempt++) {
      await page.key('ArrowDown');
      focused = await page.waitFor(`document.activeElement?.dataset?.hudId || null`, { timeout: 2000, label: 'a focused menu row' })
        .catch(() => null);
    }
    const selectable = await page.evaluate(`document.querySelectorAll('#hud [role="button"][tabindex="0"]').length`);
    const status = await page.evaluate('window.__game.status()');
    check('the menu has selectable rows', selectable >= 2, status);
    check('arrow keys move through the menu', typeof focused === 'string' && focused.length > 0, { focused, status });
    check('the game loop is running', status.frames > 0, status);

    // Start the entry level: the HUD, the rules and the status bar must all work even when the 3D
    // view cannot come up, which is exactly what a stalled renderer leaves behind.
    await page.evaluate('window.__game.start()');
    const playState = await waitForGame(page, `window.__game.status().screen === 'playing' ? window.__game.status() : null`,
      { timeout: process.env.OPENDLE_AUTOMATION_REFERENCE_WATER === '1' ? 60000 : 30000, label: 'a running level' })
      .catch(error => { check('the level starts', false, error.message); });
    check('the level starts', playState?.screen === 'playing', playState);
    // A model is a file of the build fetched when a level that places it starts, not part of the
    // document: every model the level names has to be in memory, and nothing else.
    const models = await page.evaluate('window.__game.models()');
    check('the level holds exactly the models it places', models.models === models.referenced, models);
    if (scriptletMode) {
      const counter = await waitForGame(page, `(() => {
        const node = document.querySelector('#hud [data-hud-id="${fpsCounterText}"] .hud-content');
        const status = window.__game.status();
        if (!node || !/^FPS [1-9][0-9]*$/.test(node.textContent.trim())) return null;
        const rect = node.closest('[data-hud-id]')?.getBoundingClientRect();
        return { text: node.textContent.trim(), screens: status.screens,
          topRight: Boolean(rect && rect.top < 40 && rect.right >= innerWidth - 24) };
      })()`, { timeout: 10000, label: 'the top-right FPS counter to display a measured rate' });
      check('free camera hid the main gameplay HUD', counter.screens.includes('main:off'), counter);
      check('the FPS screen remained visible beside the free camera', counter.screens.includes(`${fpsCounterScreen}:on`), counter);
      check('the FPS counter is rendered in the top-right corner', counter.text.startsWith('FPS ') && counter.topRight, counter);
      return { source, checks: steps.length, counter };
    }
    if (process.env.OPENDLE_AUTOMATION_REFERENCE_WATER === '1') {
      const water = await waitForGame(page, `document.querySelector('#view')?.dataset.referenceWater === '1'
        ? { ...document.querySelector('#view').dataset } : null`,
      { timeout: 30000, label: 'native water to render in the exported game' }).catch(async error => {
        const detail = await page.evaluate(`({ state: window.__game.status(), canvas: { ...document.querySelector('#view').dataset } })`);
        throw new Error(error.message + ': ' + JSON.stringify(detail));
      });
      check('the exported game renders reference water', water.referenceWaterKinds === 'still', water);
    }

    // The first level of a session used to need a click in the view before the mouse was captured:
    // nothing had asked for it yet, so the pointer stayed the system's and the cursor sat over the
    // game. Starting a level is the player saying they are playing.
    const captured = await page.waitFor(`window.__game.status().pointer.locked`, { timeout: 5000, label: 'the pointer to be captured' })
      .catch(() => false);
    check('the first level captures the mouse without a click', captured === true, await page.evaluate('window.__game.status()'));

    await page.evaluate(`import('/shared/escape-lock.js').then(({ fullscreenWithEscapeLock }) =>
      fullscreenWithEscapeLock(document.documentElement, navigator.keyboard, message => { throw new Error(message); }))`);
    await wait(300);
    await page.key('Escape');
    await wait(300);
    const paused = await page.evaluate('window.__game.status()');
    check('one Escape opens the pause menu and releases the mouse', paused.screen === 'pause' && !paused.pointer.locked, paused);
    await wait(6000);
    await page.key('Escape');
    await wait(4000);
    const observed = await page.send('Runtime.evaluate', { expression: 'window.__game.status()', returnByValue: true });
    check('returning to play restores capture without an extra gesture',
      observed.result.value.screen === 'playing' && observed.result.value.pointer.locked,
      observed.result.value);
    await page.key('Escape');
    await wait(300);
    const again = (await page.send('Runtime.evaluate', { expression: 'window.__game.status()', returnByValue: true })).result.value;
    check('a second Escape cycle pauses on the first press', again.screen === 'pause' && !again.pointer.locked, again);
    await wait(6000);
    await page.key('Escape');
    await wait(1500);
    const resumed = (await page.send('Runtime.evaluate', { expression: 'window.__game.status()', returnByValue: true })).result.value;
    check('a second resume restores capture without another gesture', resumed.screen === 'playing' && resumed.pointer.locked, resumed);

    // Firing must not cost the player their movement. The trigger is a mouse button and mouse look
    // is pointer lock, and taking the lock used to clear *every* held key — so a player running at
    // the moment they fired stopped dead until they let go of W and pressed it again.
    const held = () => page.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
    const released = () => page.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
    await held();
    const pressed = await page.waitFor(`window.__game.status().keys.includes('KeyW') ? window.__game.status().keys : null`,
      { timeout: 3000, label: 'the held key to reach the game' });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: 400, y: 300 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: 400, y: 300 });
    await page.evaluate(`document.dispatchEvent(new Event('pointerlockchange'))`);
    await wait(200);
    const afterShot = await page.evaluate('window.__game.status()');
    await released();
    check('a shot keeps the keys the player is holding', afterShot.keys.includes('KeyW'), { pressed, afterShot });
    check('a shot leaves the trigger in the game', afterShot.keys.includes('Mouse0') || afterShot.screen === 'playing', afterShot);
    if (process.env.OPENDLE_AUTOMATION_POINTER_ONLY === '1') {
      await page.evaluate('document.exitPointerLock()');
      await page.waitFor('!window.__game.status().pointer.locked', { timeout: 5000, label: 'a non-Escape unlock' });
      await page.key('KeyW');
      const afterUnlock = await page.evaluate('window.__game.status()');
      check('a non-Escape unlock does not open a menu', afterUnlock.screen === 'playing', afterUnlock);
      return { source, checks: steps.length, pointer: afterShot.pointer };
    }
    if (process.env.OPENDLE_AUTOMATION_REFERENCE_WATER === '1') {
      const afterWaterShot = await waitForGame(page, `window.__game.status().frames > ${afterShot.frames + 2}
        ? { state: window.__game.status(), canvas: { ...document.querySelector('#view').dataset } } : null`,
      { timeout: 30000, label: 'water frames after firing' });
      check('water remains active after firing', afterWaterShot.state.screen === 'playing' &&
        afterWaterShot.state.preview && !afterWaterShot.state.lastError &&
        afterWaterShot.canvas.referenceWater === '1', afterWaterShot);
    }
    // Walk by default, run with the speed key, and CapsLock as the always-run latch that can be
    // turned off again. The latch used to stick: its state was read from the CapsLock key's own
    // modifier flag, which some browsers report as the state the toggle is leaving.
    const keyDown = code => page.send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: code, windowsVirtualKeyCode: 0 });
    const keyUp = code => page.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: code, windowsVirtualKeyCode: 0 });
    const pressCapsLock = async () => { await keyDown('CapsLock'); await keyUp('CapsLock'); };
    const runningNow = async () => {
      await wait(250);
      return page.evaluate(`(() => { const status = window.__game.status();
        return { run: status.run, keys: status.keys, screen: status.screen, level: status.level,
          alwaysRun: status.alwaysRun, focused: status.focused, frames: status.frames,
          lastError: status.lastError }; })()`);
    };
    await keyDown('KeyW');
    await wait(200);
    const walking = await runningNow();
    await keyDown('ShiftLeft'); const withShift = await runningNow();
    await keyUp('ShiftLeft');
    const afterShift = await runningNow();
    await pressCapsLock(); const latched = await runningNow();
    await pressCapsLock(); const unlatch = await runningNow();
    const stored = await page.evaluate(`Object.fromEntries(Object.entries(localStorage))`);
    await keyUp('KeyW');
    check('the player walks by default', walking.run === false, { walking, stored });
    check('the speed key runs', withShift.run === true, { withShift, walking });
    check('letting go of the speed key walks again', afterShift.run === false, { afterShift, withShift });
    check('CapsLock runs without the speed key', latched.run === true, { latched, afterShift });
    check('pressing CapsLock again returns to walking', unlatch.run === false, { unlatch, latched });
    // Completing a level must not hand the player a free cursor. The next level rebuilds the runtime
    // and the renderer, and the pointer has to survive that — it belongs to the game, not the level.
    await page.evaluate('window.__game.start()');
    const nextLevel = await waitForGame(page, `window.__game.status().screen === 'playing' && window.__game.status().level`,
      { timeout: 30000, label: 'the next level' }).catch(() => null);
    await wait(500);
    const afterLevel = await page.evaluate('window.__game.status()');
    check('a level change keeps the mouse captured', afterLevel.pointer.locked === true, { nextLevel, afterLevel });
    // The report from a player: on a level change the game sometimes said it could not load the
    // textures and dropped back to the main menu, and a second attempt was fine. The frame that
    // started the change also finished it — with the engine it had just disposed — so the change
    // must be shown to leave the player in the *new* level with no error on screen.
    const transition = await page.evaluate(`(() => {
      const toast = document.querySelector('#toast');
      return { screen: window.__game.status().screen, level: window.__game.status().level,
        toast: toast && !toast.hidden ? toast.textContent : '', fatal: !document.querySelector('#fatal')?.hidden,
        frames: window.__game.status().frames, lastError: window.__game.status().lastError || '',
        stale: globalThis.__staleRenders || 0 };
    })()`);
    check('a level change leaves the game playing the new level',
      transition.screen === 'playing' && (!campaign || Boolean(transition.level)), transition);
    check('a level change shows no error and no fatal screen',
      !/stopped|could not start/i.test(transition.toast) && transition.fatal === false, transition);
    // Nothing in the frame that *asked* for the new level may draw with the renderer it disposed.
    check('the frame that changed the level never drew with the disposed one', transition.stale === 0, transition);
    // The bottom of the screen is the part a player notices missing first. Two checks, because the
    // two kinds of HUD answer differently: an imported campaign has classic `statusbar` elements,
    // an authored one draws its own bottom panel with ordinary elements.
    const bottom = await page.evaluate(`(() => {
      const tall = innerHeight, wide = innerWidth;
      const shown = [...document.querySelectorAll('#hud [data-hud-id]')].filter(node => !node.hidden)
        .map(node => node.getBoundingClientRect())
        .filter(rect => rect.height >= 12 && rect.width >= wide / 2 && rect.bottom >= tall - 8);
      return { count: shown.length, rect: shown.length
        ? [Math.round(shown[0].x), Math.round(shown[0].y), Math.round(shown[0].width), Math.round(shown[0].height)] : null };
    })()`);
    check('the bottom of the screen carries a bar', bottom.count > 0, { ...bottom, playState });
    if (classicBar) {
      check('the classic status bar is on screen', playState.statusBar.nodeHidden === 0 && (playState.statusBar.rect?.[3] ?? 0) > 0, playState.statusBar);
      check('the status bar sits at the bottom', (playState.statusBar.rect?.[1] ?? 0) > playState.statusBar.window[1] / 2, playState.statusBar);
    }

    // Saves must work in the exported game, and "work" includes still being there tomorrow: the
    // game is served from a port derived from its own name, and the port is the browser origin, so
    // the same build opens the same storage. Save, quit, start again, load.
    const saved = await page.evaluate(`(() => {
      window.__game.request({ type: 'save', slot: 1 });
      const status = window.__game.status();
      return { slots: status.saveSlots, saveStatus: status.saveStatus, level: status.level };
    })()`);
    await waitForGame(page, `window.__game.status().saveSlots[0] !== ''`, { timeout: 20000, label: 'slot 1 to be written' })
      .catch(() => null);
    const written = await page.evaluate('window.__game.status()');
    check('Save writes the slot the menu offers', written.saveSlots[0] !== '', { saved, written });
    check('Save reports what it did, not a studio message', /saved in slot 1/i.test(written.saveStatus), written.saveStatus);
    await page.evaluate(`(() => { window.__game.status(); return true; })()`);

    // A rule's own checkpoint goes through the same record, in the envelope the studio writes, and
    // `loadGameState` asks `saveFiles` whether the name exists before offering it.
    const file = await page.evaluate(`(() => {
      window.__game.request({ type: 'save-file', kind: 'game', file: 'checkpoint' });
      const status = window.__game.status();
      return { files: status.saveFiles, status: status.saveStatus };
    })()`);
    check('a rule can write a whole-game save file', file.files.includes('checkpoint'), file);
    check('the save file reports itself', /saved the game to the save file checkpoint/i.test(file.status), file.status);

    // And the same through the path a real exit takes: a request the *frame loop* carries out, so
    // the transition happens with a frame already in flight.
    let inFrame = null;
    const nextId = await page.evaluate(`(() => {
      const levels = window.__game.levels();
      const current = window.__game.status().level;
      return levels.map(level => level.id || level).find(id => id && id !== current) || null;
    })()`);
    if (nextId) {
      const staleBefore = await page.evaluate('globalThis.__staleRenders || 0');
      await page.evaluate(`window.__game.enqueue({ type: 'level', levelId: ${JSON.stringify(nextId)}, carryProgress: false })`);
      const arrived = await waitForGame(page, `window.__game.status().screen === 'playing' && window.__game.status().level === ${JSON.stringify(nextId)}`,
        { timeout: 30000, label: 'the level the frame loop started' }).catch(() => null);
      await wait(400);
      inFrame = await page.evaluate(`(() => {
        const toast = document.querySelector('#toast');
        return { level: window.__game.status().level, screen: window.__game.status().screen,
          toast: toast && !toast.hidden ? toast.textContent : '', lastError: window.__game.status().lastError || '',
          stale: globalThis.__staleRenders || 0, diagnostics: globalThis.__frameDiagnostics || null };
      })()`);
      check('a level change the frame loop carries out arrives', Boolean(arrived) && inFrame.screen === 'playing', inFrame);
      check('and it neither drew with the disposed engine nor reported an error',
        inFrame.stale === staleBefore && !/stopped|could not start/i.test(inFrame.toast), inFrame);
    }
    const errors = (page.events || []).filter(event => event.method === 'Runtime.exceptionThrown');
    check('the game booted without a page exception', errors.length === 0,
      errors.slice(0, 2).map(event => event.params?.exceptionDetails?.exception?.description));
    await player.closeGracefully();
    // The game keeps its saves in browser storage, whose identity *is* its loopback port. A relaunch
    // that starts before the old listener has released the port walks to the next one and loses
    // them, so the run waits for the socket to go free the way a player's second double-click does.
    await waitForPortFree(gamePortFor(slug), 15000);
    // A hidden window is never painted, and Chromium does not commit its browser storage for one:
    // the slot written a moment ago is in memory but not on disk when the next launch reads it.
    // Players' windows are painted, so this only limits what automation can prove — the earlier
    // save and save-file checks still run, they just cannot be repeated across a restart here.
    const persists = visibleWindows();
    if (!persists) console.log('save persistence after a restart: skipped, it needs a painted window (OPENDLE_AUTOMATION_VISIBLE=1)');
    if (!persists) {
      await player.stop();
      return { source, menuRows: menu.rows, labels: menu.labels, focused, classicBar, bottom,
        keysAfterShot: afterShot.keys, pointer: { captured, afterLevel: afterLevel.pointer },
        saves: { slot: written.saveSlots[0], status: written.saveStatus, files: file.files, persistence: 'skipped' },
        transition: inFrame, splash };
    }
    const relaunched = await launchPlayer(join(scratch, slug), join(scratch, manifest.runtime.executable));
    try {
      await waitForGame(relaunched.page, `document.querySelectorAll('#hud [role="button"]').length > 0`,
        { timeout: 30000, label: 'the menu after a restart' }).catch(() => null);
      // The slots are read from browser storage while the menu is being built, so a menu that is
      // already on screen can still be showing an empty list for a moment.
      await waitForGame(relaunched.page, `window.__game.status().saveSlots[0] !== '' ? true : null`,
        { timeout: 15000, label: 'the saved game to be listed again' }).catch(() => null);
      const before = await relaunched.page.evaluate('window.__game.status()');
      check('the relaunched game uses the same storage origin', before.origin === written.origin,
        { first: written.origin, second: before.origin });
      check('the relaunched game keeps the same storage scope',
        before.saveIdentity === written.saveIdentity, { first: written.saveIdentity, second: before.saveIdentity,
          keysBefore: written.storageKeys, keysAfter: before.storageKeys });
      check('the slots are still there after a restart', before.saveSlots[0] !== '', { before, debug: before.saveDebug });
      await relaunched.page.evaluate(`window.__game.request({ type: 'load', slot: 1 })`);
      const resumed = await waitForGame(relaunched.page,
        `window.__game.status().screen === 'playing' ? window.__game.status() : null`,
        { timeout: 45000, label: 'the loaded game' }).catch(() => null);
      const afterLoad = resumed || await relaunched.page.evaluate('window.__game.status()');
      check('Load resumes the saved game', Boolean(resumed), afterLoad);
      check('the loaded game has no load error', !afterLoad.lastLoadError, afterLoad.lastLoadError);
      check('Load resumes the level the save names', afterLoad.level === written.saveSlots[0].split(' / ')[0], { afterLoad, slot: written.saveSlots[0] });
    } finally {
      await relaunched.stop();
    }
    return { source, menuRows: menu.rows, labels: menu.labels, focused, classicBar, bottom, keysAfterShot: afterShot.keys,
      pointer: { captured, afterLevel: afterLevel.pointer },
      saves: { slot: written.saveSlots[0], status: written.saveStatus, files: file.files },
      transition: inFrame };
  } finally {
    await player.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
}
