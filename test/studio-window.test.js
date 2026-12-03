import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { startStudioDesktop } from '../server/studio-window.js';

function fixture(t) {
  const profile = mkdtempSync(join(tmpdir(), 'opendle-desktop-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const windows = [], external = [], errors = [], paths = new Map(), session = {};
  const app = new EventEmitter();
  Object.assign(app, {
    lock: true, quits: 0, setName(name) { this.name = name; }, setAppUserModelId(id) { this.id = id; },
    setDesktopName(name) { this.desktopName = name; }, setPath: (key, path) => paths.set(key, path),
    requestSingleInstanceLock(data) { this.lockData = data; return this.lock; }, whenReady: async () => {},
    quit() { this.quits++; },
  });
  session.setPermissionRequestHandler = handler => { session.request = handler; };
  session.setPermissionCheckHandler = handler => { session.check = handler; };
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.shown = 0; this.focused = 0; this.minimized = false;
      this.webContents = new EventEmitter();
      this.webContents.session = session;
      this.webContents.getURL = () => this.url || '';
      this.webContents.setAudioMuted = muted => { this.webContents.audioMuted = muted; };
      this.webContents.isAudioMuted = () => this.webContents.audioMuted === true;
      this.webContents.setWindowOpenHandler = handler => { this.openHandler = handler; };
      this.webContents.executeJavaScript = async () => true;
      this.closed = false;
      windows.push(this);
    }
    async loadURL(url) { this.url = url; this.loads = (this.loads || 0) + 1; this.emit('ready-to-show'); }
    isDestroyed() { return this.closed; }
    destroy() { this.closed = true; this.emit('closed'); }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault: () => { prevented = true; } });
      if (!prevented) { this.closed = true; this.emit('closed'); }
    }
    isMinimized() { return this.minimized; }
    restore() { this.minimized = false; }
    show() { this.shown++; }
    focus() { this.focused++; }
  }
  const Menu = { setApplicationMenu(value) { this.current = value; } };
  const dialog = { choice: 0, showErrorBox: (...args) => errors.push(args), showMessageBoxSync() { return this.choice; } };
  const electron = { app, BrowserWindow, Menu, dialog, shell: { openExternal: async url => external.push(url) } };
  return { electron, app, profile, windows, session, external, errors, paths,
    args: ['--url', 'http://127.0.0.1:3456/', '--profile', profile] };
}

test('desktop shell has Studio identity, persistent data and no browser or Node interface', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  assert.equal(f.app.name, 'OpenDLE: Studio');
  assert.equal(f.app.id, 'org.opendle.Studio');
  assert.equal(f.paths.get('userData'), f.profile);
  assert.equal(f.paths.get('sessionData'), join(f.profile, 'session'));
  if (process.platform === 'linux') assert.equal(f.app.desktopName, 'org.opendle.Studio.desktop');
  assert.equal(f.electron.Menu.current, null);
  assert.equal(f.windows.length, 1);
  const window = f.windows[0];
  assert.equal(window.options.title, 'OpenDLE: Studio');
  assert.equal(window.options.width, 1440);
  assert.equal(window.options.height, 960);
  assert.ok(existsSync(window.options.icon));
  assert.deepEqual(window.options.webPreferences,
    { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true });
  assert.equal(window.options.show, false);
  assert.notEqual(window.webContents.audioMuted, true, 'normal windows keep their audio');
  assert.equal(window.shown, 1, 'first paint shows the native window');
  assert.equal(window.url, 'http://127.0.0.1:3456/');
  f.app.emit('window-all-closed');
  assert.equal(f.app.quits, 1);
});

test('desktop relaunch focuses the existing document without reloading unsaved edits', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  f.windows[0].minimized = true;
  f.app.emit('second-instance', {}, [], '', { url: 'http://127.0.0.1:3456/' });
  await setImmediate();
  assert.equal(f.windows.length, 1);
  assert.equal(f.windows[0].loads, 1);
  assert.equal(f.windows[0].minimized, false);
  assert.equal(f.windows[0].focused, 1);
  f.app.emit('second-instance', {}, [], '', { url: 'http://127.0.0.1:4567/' });
  await setImmediate();
  assert.equal(f.windows.length, 2, 'a different local service does not navigate away from the first document');
  assert.equal(f.windows[1].url, 'http://127.0.0.1:4567/');
});

test('secondary desktop process exits without creating a duplicate window', async t => {
  const f = fixture(t);
  f.app.lock = false;
  await startStudioDesktop(f.electron, f.args);
  assert.equal(f.app.quits, 1);
  assert.equal(f.windows.length, 0);
});

test('desktop navigation keeps remote pages out of the shell and grants only local editor interaction permissions', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  const window = f.windows[0], contents = window.webContents;
  assert.deepEqual(window.openHandler({ url: 'https://example.com/help' }), { action: 'deny' });
  await setImmediate();
  assert.deepEqual(f.external, ['https://example.com/help']);
  window.openHandler({ url: 'file:///etc/passwd' });
  assert.equal(f.external.length, 1);
  let blocked = 0;
  contents.emit('will-navigate', { preventDefault: () => { blocked++; } }, 'https://example.com/');
  assert.equal(blocked, 1);
  contents.emit('will-navigate', { preventDefault: () => { blocked++; } }, 'http://127.0.0.1:3456/');
  assert.equal(blocked, 1);
  contents.emit('will-redirect', { preventDefault: () => { blocked++; } }, 'https://example.com/redirected');
  assert.equal(blocked, 2, 'redirects cannot move the editor into a remote origin either');
  let granted;
  f.session.request(contents, 'pointerLock', value => { granted = value; });
  assert.equal(granted, true);
  f.session.request(contents, 'media', value => { granted = value; });
  assert.equal(granted, false);
  assert.equal(f.session.check(contents, 'keyboardLock', 'http://127.0.0.1:3456/'), true);
  assert.equal(f.session.check(contents, 'keyboardLock', 'https://example.com'), false);
  assert.equal(f.session.check(contents, 'notifications', 'http://127.0.0.1:3456'), false);
  assert.equal(f.session.check({ getURL: () => '' }, 'pointerLock', ''), false);
  assert.equal(f.session.check(null, 'pointerLock', 'http://127.0.0.1:3456'), false);
});

test('the page is not asked a second time after the shell has already decided', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  let allowed = 0, asked = 0;
  f.electron.dialog.showMessageBoxSync = () => { asked++; return 0; };
  const event = { preventDefault: () => { allowed++; } };
  // A close that reaches the page's own `beforeunload` has already been decided by the shell: the
  // second question used to appear on top of the first one.
  f.windows[0].webContents.emit('will-prevent-unload', event);
  assert.equal(allowed, 1, 'the unload is allowed');
  assert.equal(asked, 0, 'and nothing asks again');
});

test('native close waits for the renderer to finish saving and coalesces repeated close requests', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  const window = f.windows[0], saved = Promise.withResolvers();
  let requests = 0;
  window.webContents.executeJavaScript = async script => {
    assert.match(script, /window\.opendleSaveBeforeClose\(\)/);
    requests++;
    return saved.promise;
  };
  window.close(); window.close();
  assert.equal(window.closed, false);
  assert.equal(requests, 1, 'a second click does not start a second save');
  saved.resolve(true);
  await setImmediate();
  assert.equal(window.closed, true, 'a saved project closes');
});

test('a cancelled close does not wedge the window, and the next attempt closes it', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  const window = f.windows[0], dialogs = [];
  f.electron.dialog.showMessageBoxSync = function (_window, options) { dialogs.push(options); return this.choice; };
  window.webContents.executeJavaScript = async () => false;

  // Keep editing: the window stays, and the guard is ready for another attempt.
  f.electron.dialog.choice = 0;
  window.close();
  await setImmediate();
  assert.equal(window.closed, false);
  assert.equal(dialogs.length, 1);

  // This is the bug that made the window impossible to close: the second attempt used to be
  // swallowed by a flag that only cleared on a successful close.
  f.electron.dialog.choice = 1;
  window.close();
  await setImmediate();
  assert.equal(window.closed, true, 'the second attempt is decided again and closes');
  assert.equal(dialogs.length, 2);
});

test('native close keeps Studio open when the save fails, and offers to close without losing the draft', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  const window = f.windows[0], scripts = [], dialogs = [];
  window.webContents.executeJavaScript = async script => {
    scripts.push(script);
    if (script.includes('opendleSaveBeforeClose')) throw new Error('Disk full');
    return true;
  };
  f.electron.dialog.showMessageBoxSync = function (_window, options) { dialogs.push(options); return this.choice; };
  window.close();
  await setImmediate();
  assert.equal(window.closed, false, 'Keep editing is the default');
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /could not be saved/);
  assert.match(dialogs[0].detail, /Disk full/);
  assert.match(dialogs[0].detail, /browser draft/, 'the offer says what happens to the unsaved edits');
  assert.deepEqual(dialogs[0].buttons, ['Keep editing', 'Close without saving']);

  // Choosing to close anyway closes. `destroy` is what does it, so the renderer is never asked
  // anything else — a page that cannot answer must not keep the window alive.
  f.electron.dialog.choice = 1;
  window.close();
  await setImmediate();
  assert.equal(window.closed, true);
  assert.equal(scripts.some(script => script.includes('opendleCloseWithoutSaving')), false,
    'closing no longer depends on the page setting a flag');

  // A save that works needs no dialog at all.
  const clean = fixture(t);
  await startStudioDesktop(clean.electron, clean.args);
  clean.windows[0].webContents.executeJavaScript = async () => true;
  let asked = 0;
  clean.electron.dialog.showMessageBoxSync = () => { asked++; return 0; };
  clean.windows[0].close();
  await setImmediate();
  assert.equal(clean.windows[0].closed, true);
  assert.equal(asked, 0);
});

test('the close offer says whether the unsaved edits survive, so a large campaign is not promised a draft', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  const window = f.windows[0], dialogs = [];
  window.webContents.executeJavaScript = async script => {
    if (script.includes('opendleSaveBeforeClose')) throw new Error('The local service is not answering');
    if (script.includes('opendleUnsavedEditsAreBackedUp')) return false;
    return true;
  };
  f.electron.dialog.showMessageBoxSync = function (_window, options) { dialogs.push(options); return this.choice; };
  window.close();
  await setImmediate();
  assert.match(dialogs.at(-1).detail, /will be lost/);
  assert.match(dialogs.at(-1).detail, /export a backup/);
  assert.doesNotMatch(dialogs.at(-1).detail, /browser draft/);

  // A draft that does hold them is offered as the reason closing is safe.
  window.webContents.executeJavaScript = async script => {
    if (script.includes('opendleSaveBeforeClose')) throw new Error('The local service is not answering');
    if (script.includes('opendleUnsavedEditsAreBackedUp')) return true;
    return true;
  };
  window.close();
  await setImmediate();
  assert.match(dialogs.at(-1).detail, /browser draft/);
  assert.doesNotMatch(dialogs.at(-1).detail, /will be lost/);
});

test('native close reports a document that is still unsaved instead of closing silently', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, f.args);
  const window = f.windows[0], dialogs = [];
  window.webContents.executeJavaScript = async () => false;
  f.electron.dialog.showMessageBoxSync = function (_window, options) { dialogs.push(options); return this.choice; };
  window.close();
  await setImmediate();
  assert.equal(window.closed, false);
  assert.match(dialogs.at(-1).detail, /still has unsaved changes/);
  f.electron.dialog.choice = 1;
  window.close();
  await setImmediate();
  assert.equal(window.closed, true);
});

test('desktop entry refuses remote targets and missing profiles before opening a window', async t => {
  const f = fixture(t);
  await assert.rejects(startStudioDesktop(f.electron, ['--url', 'https://example.com/', '--profile', f.profile]), /Only the local/);
  await assert.rejects(startStudioDesktop(f.electron, ['--url', 'http://127.0.0.1:3456/']), /persistent --profile/);
  assert.equal(f.windows.length, 0);
});

test('a hidden automation window can never be made fullscreen', async t => {
  // A fullscreen window is one the compositor is entitled to put on screen, which would show an
  // automation run to whoever is using the machine. It stays focusable: pointer lock, which a
  // played level needs, is refused to a window that cannot be focused.
  const hidden = fixture(t);
  await startStudioDesktop(hidden.electron, [...hidden.args, '--hidden']);
  assert.equal(hidden.windows[0].options.fullscreenable, false);
  assert.notEqual(hidden.windows[0].options.focusable, false);
  assert.equal(hidden.windows[0].options.skipTaskbar, true);
  assert.equal(hidden.windows[0].shown, 0, 'and it is never shown');
  assert.equal(hidden.windows[0].webContents.audioMuted, true, 'hidden runs cannot play through speakers');
  const child = new hidden.electron.BrowserWindow({});
  hidden.windows[0].webContents.emit('did-create-window', child);
  assert.equal(child.webContents.audioMuted, true, 'hidden detached windows are muted too');
  const watched = fixture(t);
  await startStudioDesktop(watched.electron, [...watched.args, '--show']);
  assert.notEqual(watched.windows[0].options.fullscreenable, false, 'a window somebody watches may go fullscreen');
  assert.notEqual(watched.windows[0].webContents.audioMuted, true, 'visible runs retain audio');
});

test('desktop load failures reject startup and remove the failed hidden window', async t => {
  const f = fixture(t);
  let destroyed = false;
  f.electron.BrowserWindow.prototype.loadURL = async () => { throw new Error('Editor service is unavailable'); };
  f.electron.BrowserWindow.prototype.destroy = function () { destroyed = true; this.emit('closed'); };
  await assert.rejects(startStudioDesktop(f.electron, f.args), /Editor service is unavailable/);
  assert.equal(destroyed, true);
});

test('a load another navigation superseded keeps the window instead of closing the studio', async t => {
  const f = fixture(t);
  const aborted = Object.assign(new Error('ERR_ABORTED (-3) loading the editor'), { code: 'ERR_ABORTED' });
  f.electron.BrowserWindow.prototype.loadURL = async () => { throw aborted; };
  let destroyed = false;
  f.electron.BrowserWindow.prototype.destroy = function () { destroyed = true; this.emit('closed'); };
  await startStudioDesktop(f.electron, f.args);
  assert.equal(destroyed, false, 'an aborted load is not a failed startup');
  assert.equal(f.windows.length, 1);
});

test('desktop bootstrap does not block Electron readiness and accepts runtime switches before the entry path', async () => {
  const ready = Promise.withResolvers(), steps = [];
  const source = readFileSync(new URL('../scripts/studio-desktop.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replace('import.meta.url', 'entryURL');
  const context = {
    app: {}, BrowserWindow: {}, Menu: {}, dialog: {}, shell: {}, console,
    process: { argv: ['/electron', '--remote-debugging-port=1234', '/studio-desktop.js', '--url', 'http://127.0.0.1:3456/', '--profile', '/profile'] },
    entryURL: 'file:///studio-desktop.js', fileURLToPath: () => '/studio-desktop.js',
    startStudioDesktop: async (_electron, args) => { steps.push(args); await ready.promise; steps.push('opened'); },
  };
  runInNewContext(source, context);
  assert.deepEqual(steps, [['--url', 'http://127.0.0.1:3456/', '--profile', '/profile']]);
  ready.resolve();
  await setImmediate();
  assert.equal(steps[1], 'opened');
  const errors = [];
  context.startStudioDesktop = async () => { throw new Error('Editor startup failed'); };
  context.console = { error: message => errors.push(message) };
  context.dialog = { showErrorBox: (title, message) => errors.push(`${title}: ${message}`) };
  context.app = { exit: code => errors.push(code) };
  runInNewContext(source, context);
  await setImmediate();
  assert.match(errors[0], /Editor startup failed/);
  assert.match(errors[1], /could not start: Editor startup failed/);
  assert.equal(errors[2], 1);
});

test('an unattended window never raises a modal that waits for a click', async t => {
  // An automation run has nobody in front of it. A native "close without saving?" box used to
  // appear when the save failed — the server was killed with the run — and it stayed on screen,
  // modal, until the person at the machine pressed a button. The run that spawned it looked hung.
  for (const flag of ['--hidden', '--no-close-prompt']) {
    const f = fixture(t);
    await startStudioDesktop(f.electron, [...f.args, flag]);
    const window = f.windows[0];
    let asked = 0;
    f.electron.dialog.showMessageBoxSync = () => { asked++; return 0; };
    window.webContents.executeJavaScript = async script => {
      if (script.includes('opendleSaveBeforeClose')) throw new Error('The local service is not answering');
      return true;
    };
    window.close();
    await setImmediate();
    assert.equal(asked, 0, `${flag} asks nobody`);
    assert.equal(window.closed, true, `${flag} closes, so the run can finish`);
    assert.equal(f.errors.length, 0, 'and no error box replaces the question');
  }
});

test('a save that still succeeds closes an unattended window without asking either', async t => {
  const f = fixture(t);
  await startStudioDesktop(f.electron, [...f.args, '--hidden']);
  const window = f.windows[0];
  let asked = 0, saves = 0;
  f.electron.dialog.showMessageBoxSync = () => { asked++; return 0; };
  window.webContents.executeJavaScript = async () => { saves++; return false; };
  window.close();
  await setImmediate();
  assert.equal(saves, 1, 'the page is still asked to save');
  assert.equal(asked, 0);
  assert.equal(window.closed, true);
});
