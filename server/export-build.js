import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { validateProject, gameVersionOf } from '../shared/project.js';
import { virtualMeshProjectKey } from '../shared/virtual-mesh.js';
import { documentBytes, packProject } from './project-folder.js';
import { gameModuleClosure, gameVendorFiles, gameDataFiles, importSpecifiers } from './game-build.js';
import { gameVersionFile } from './version.js';
import { buildVirtualMeshRuntime } from '../tools/build-virtual-mesh.mjs';

const MiB = 1024 * 1024;
/**
 * A file at most this large is compressed in memory, and kept stored when deflate does not pay;
 * a larger one is streamed from disk, so an export never holds a game's assets in memory at once.
 */
const STREAM_ENTRY_BYTES = 16 * MiB;
/** Already-compressed payloads a streamed entry stores rather than deflating for nothing. */
const STORED_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'ktx2', 'basis', 'ogg', 'oga', 'opus',
  'mp3', 'm4a', 'aac', 'flac', 'mp4', 'webm', 'mkv', 'zip', 'pk3', 'pk7', 'gz', 'br', 'zst', 'asar']);
const ZIP32_MAX = 0xffffffff;
const deflateRaw = promisify(zlib.deflateRaw);
const engineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function check(value, message) {
  if (!value) throw new Error(message);
}

export function assertSafeBuildPath(path) {
  check(typeof path === 'string' && path.length > 0 && path.length <= 512, `Unsafe build path: ${path}`);
  check(!path.includes('\\'), `Unsafe build path uses a backslash: ${path}`);
  check(!path.includes('\0') && !/[\u0000-\u001f\u007f]/.test(path), `Unsafe build path uses control characters: ${path}`);
  check(!path.startsWith('/') && !/^[A-Za-z]:/.test(path), `Unsafe build path is absolute: ${path}`);
  check(!path.includes('//') && !path.endsWith('/'), `Unsafe build path has an empty segment: ${path}`);
  check(path.split('/').every(part => part !== '' && part !== '.' && part !== '..'), `Unsafe build path has a traversal segment: ${path}`);
  return path;
}

export function slugifyTitle(title) {
  const slug = String(title ?? '').normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return slug || 'opendle-game';
}

function checkVersion(version) {
  const text = typeof version === 'string' ? version.trim() : '';
  check(text.length > 0 && text.length <= 128 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(text),
    'Portable build version must be SemVer, for example 0.1.0');
  return text;
}

/** The platforms a build can name. `portable` means "the same folder everywhere". */
const PLATFORM_TARGETS = new Map([
  ['portable', 'portable'], ['any', 'portable'], ['web', 'portable'],
  ['windows', 'windows'], ['win32', 'windows'], ['win', 'windows'],
  ['linux', 'linux'], ['macos', 'macos'], ['darwin', 'macos'], ['mac', 'macos'],
]);

/** Electron ships Windows and Linux distributions this build can carry; see electron-runtime.js. */
function checkBundledTarget(target) {
  check(target === 'windows' || target === 'linux',
    `A bundled build can be made for Windows or Linux. ${target === 'macos'
      ? 'macOS needs a signed .app bundle, which this build cannot produce; export a portable build for macOS.'
      : `Use windows or linux, not ${target}.`}`);
  return target;
}

function checkPlatform(platform) {
  const target = PLATFORM_TARGETS.get(typeof platform === 'string' ? platform.trim().toLowerCase() : platform);
  check(target, `Unsupported export platform: ${platform}. Use windows, macos, linux or portable.`);
  return target;
}

/**
 * What the exported game runs on.
 *
 * `portable` is a folder that needs Node.js and a browser already installed. `bundled`
 * carries Electron with the game, so a machine with neither just runs the executable.
 */
const RUNTIMES = new Map([['portable', 'portable'], ['node', 'portable'], ['bundled', 'bundled'], ['app', 'bundled']]);

function checkRuntime(runtime) {
  const name = RUNTIMES.get(String(runtime ?? '').trim().toLowerCase());
  check(name, `Unsupported export runtime: ${runtime}. Use portable or bundled.`);
  return name;
}

function checkDate(now) {
  check(now instanceof Date && Number.isFinite(now.getTime()), 'Portable build export date must be a valid Date');
  check(now.getUTCFullYear() >= 1980 && now.getUTCFullYear() <= 2107, 'Portable build export date must be between 1980 and 2107');
  return now;
}

/**
 * A build has no size or file-count limit of its own: it is streamed, and ZIP64 carries archives
 * past 4 GiB and 65535 entries. A caller can still bound one — a test, or a host with a quota.
 */
function checkLimits(limits = {}) {
  const bounds = { maxBytes: Infinity, maxFiles: Infinity };
  for (const key of ['maxBytes', 'maxFiles']) {
    if (limits[key] === undefined) continue;
    check(Number.isSafeInteger(limits[key]) && limits[key] > 0, `Portable build limit ${key} must be a positive integer`);
    bounds[key] = limits[key];
  }
  return bounds;
}

/** The import-specifier scanner the game build shares; it is defined with that module. */
export { importSpecifiers };

function fileMode(file) {
  let mode = 0o644;
  try { mode = statSync(file).mode & 0o777; }
  catch { return 0o644; }
  return mode & 0o111 ? 0o755 : 0o644;
}

function readSource(file) {
  check(existsSync(file), `Missing portable build source: ${file}. Install dependencies and run the export from a full OpenDLE checkout.`);
  return readFileSync(file);
}

export function virtualMeshBuildFiles(root, project) {
  const cacheDirectory = join(root, 'data/virtual-mesh-cache/worlds');
  if (!existsSync(cacheDirectory)) return [];
  const projectKey = virtualMeshProjectKey(project);
  const candidates = [];
  for (const entry of readdirSync(cacheDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[\da-f]{64}$/.test(entry.name)) continue;
    const worldDirectory = join(cacheDirectory, entry.name);
    const sceneFile = join(worldDirectory, 'scene.json');
    if (!existsSync(sceneFile)) continue;
    let scene;
    try { scene = JSON.parse(readFileSync(sceneFile, 'utf8')); }
    catch { continue; }
    if (scene.projectKey === projectKey && scene.staticBasePath === `/virtual-mesh-cache/worlds/${entry.name}/static-assets`) {
      candidates.push({ worldId: entry.name, worldDirectory, sceneFile, updated: statSync(sceneFile).mtimeMs });
    }
  }
  candidates.sort((a, b) => b.updated - a.updated);
  const selected = candidates[0];
  if (!selected) return [];
  const assetsDirectory = join(selected.worldDirectory, 'static-assets');
  if (!existsSync(assetsDirectory)) return [];
  const files = [{ path: 'virtual-mesh-cache/scene.json', data: readFileSync(selected.sceneFile) }];
  for (const relative of listFiles(assetsDirectory)) {
    files.push({
      path: `virtual-mesh-cache/worlds/${selected.worldId}/static-assets/${relative}`,
      data: { file: join(assetsDirectory, ...relative.split('/')) },
    });
  }
  return files;
}

/** Every file of a directory tree, as `/`-separated relative paths, for the Electron runtime copy. */
function listFiles(directory, prefix = '', depth = 0) {
  check(depth <= 8, `Build source directory is too deep: ${directory}`);
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.isSymbolicLink()) throw new Error(`Build sources must not contain symlinks: ${join(directory, entry.name)}`);
    if (entry.isDirectory()) files.push(...listFiles(join(directory, entry.name), `${prefix}${entry.name}/`, depth + 1));
    else if (entry.isFile()) files.push(`${prefix}${entry.name}`);
  }
  return files;
}

/**
 * The files of a build, by path.
 *
 * `contents` is bytes, text, or `{ file }` — a file on disk that is only read while the archive is
 * written, so a game's models, sky images and the Electron runtime are never all in memory.
 */
function createCollector(limits) {
  const files = new Map();
  let total = 0;
  return {
    add(path, contents, mode = 0o644) {
      assertSafeBuildPath(path);
      check(!files.has(path), `Duplicate portable build path: ${path}`);
      check(files.size + 1 <= limits.maxFiles, `OpenDLE portable build exceeds the ${limits.maxFiles} file limit`);
      let entry;
      if (contents && typeof contents === 'object' && typeof contents.file === 'string') {
        const info = statSync(contents.file);
        check(info.isFile(), `Portable build source is not a file: ${contents.file}`);
        entry = { path, file: contents.file, size: info.size, mode };
      } else {
        const data = Buffer.isBuffer(contents) ? contents : Buffer.from(String(contents), 'utf8');
        entry = { path, data, size: data.length, mode };
      }
      total += entry.size;
      check(total <= limits.maxBytes, `OpenDLE portable build exceeds the ${limits.maxBytes} byte limit`);
      files.set(path, entry);
    },
    get total() { return total; },
    entries() { return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)); },
  };
}

/** SHA-256 of an entry, streaming a file-backed one rather than reading it whole. */
async function entryDigest(entry) {
  if (entry.data) return sha256(entry.data);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(entry.file)) { hash.update(chunk); size += chunk.length; }
  check(size === entry.size, `${entry.path} changed while the build was being made`);
  return hash.digest('hex');
}

function projectDocument(projectJson, project, maxBytes) {
  let value;
  if (projectJson === undefined || projectJson === null) {
    check(project && typeof project === 'object' && !Array.isArray(project), 'Portable builds need a project or projectJson');
    value = project;
  } else if (typeof projectJson === 'string') {
    check(maxBytes === Infinity || Buffer.byteLength(projectJson, 'utf8') <= maxBytes, `OpenDLE portable build exceeds the ${maxBytes} byte limit`);
    try { value = JSON.parse(projectJson); }
    catch (error) { throw new Error(`Exported project JSON is invalid: ${error.message}`); }
  } else {
    check(typeof projectJson === 'object' && !Array.isArray(projectJson) && !Buffer.isBuffer(projectJson),
      'projectJson must be an exported project JSON string or object');
    value = projectJson;
  }
  check(value && typeof value === 'object' && !Array.isArray(value), 'Exported project document must be a JSON object');
  const document = Object.hasOwn(value, 'project') && Object.hasOwn(value, 'revision')
    ? { project: value.project, revision: checkRevision(value.revision) }
    : { project: value, revision: 0 };
  try { validateProject(document.project); }
  catch (error) { throw new Error(`Exported project is invalid: ${error.message}`); }
  return document;
}

function checkRevision(revision) {
  check(Number.isSafeInteger(revision) && revision >= 0, 'Exported project revision must be a non-negative integer');
  return revision;
}

function projectTitle(project, documentProject) {
  const raw = (project && typeof project.title === 'string' && project.title.trim())
    || (typeof documentProject.title === 'string' && documentProject.title.trim()) || '';
  const title = String(raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100);
  return title || 'OpenDLE game';
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * The README of a game build.
 *
 * It describes a game folder, not a studio folder: there is no editor here to explain, and the data
 * layout is the part a person actually needs when they want to know where their level data went.
 */
function readmeText({ title, slug, engineVersion, target, exportDate, runtime = 'portable', executable = null }) {
  if (runtime === 'bundled') return bundledReadme({ title, slug, engineVersion, target, exportDate, executable });
  return `# ${title}

OpenDLE game build. Exported ${exportDate} with OpenDLE: Studio ${engineVersion} for ${target}.

This folder is the finished game: a player, its data and nothing else. It opens on a main menu and
plays in fullscreen. The editor that made it is not part of this build.

## Requirements

- **Node.js 22 or newer** on your \`PATH\`. The launcher serves the folder with the Node.js you
  already have; there is no \`npm install\` step. Get it from https://nodejs.org/.
- **A Chromium-based browser** (Chrome, Edge, Brave or Chromium) for the best result. Any modern
  browser plays the game; Chromium can also run it as an app window without browser chrome.

## Play

- **Windows:** double-click \`launch.cmd\`.
- **macOS and Linux:** run \`./launch.sh\`.

The launcher starts a private server on a free \`127.0.0.1\` port and opens the game. Press
**Fullscreen** in the options, or use the browser's own fullscreen key, for a borderless game.
Set \`PORT\` to force a port, or \`OPENDLE_NO_BROWSER=1\` to start the server without opening a window.

## What is inside

| Path | Contents |
| --- | --- |
| \`index.html\`, \`game.js\`, \`game.css\` | The game: its own project menus, the player and the level loop |
| \`assets.js\`, \`defaults.js\`, \`defaults-model.js\` | Split payloads back into memory, and the menus/HUD a project without them gets |
| \`render.js\`, \`audio.js\`, \`hud-view.js\`, \`*.js\` | The engine modules this game imports, and only those |
| \`shared/\` | Engine rules: runtime, physics, actors, ACS, events, sectors |
| \`vendor/three/\`, \`vendor/three-addons/\`, \`vendor/rapier/\` | The renderer and physics libraries, ready to load |
| \`server/game-serve.js\` | A dependency-free static server and browser launcher |
| \`data/project.json\` | The document: title, map, objects, rules, HUD — small enough to read |
| \`data/game.json\` | The campaign: every level, its name and where it leads |
| \`data/actors.json\` | The actor table (monsters, weapons, decorations) |
| \`data/assets/\` | One file per texture, flat, sprite, sound and model |
| \`version.ini\` | Two versions: \`[engine] e_version\` is the studio build that made this game, \`[game] g_version\` is this game's own release |
| \`build.json\` | Manifest: engine version, game version, title, export date, every file and its SHA-256 |

Only the level being played is loaded into memory, so a large campaign costs disk rather than RAM.

## Hosting it

The folder is a plain static site: serve it with any web server (\`npx serve\`, nginx, GitHub Pages)
and open \`index.html\`. Nothing on the machine is written to: progress through the levels is kept in
the browser's own storage.

## Limitations

- This is not a single executable: it needs Node.js 22+ and a browser. A build for "Runs on any
  computer" carries its own Electron runtime instead.
- Single player, offline: no network or multiplayer support.
- Difficulty, saved-game slots and the in-game menus come from the project; a project that has none
  still plays, with a plain pause menu.
- Redistribution follows \`LICENSE\`: shipping the OpenDLE runtime with your game is permitted, and
  this license must travel with the build.
`;
}

/** A file name a person can double-click: the title, minus what a file system refuses. */
function gameExecutableName(title, target) {
  const safe = String(title).replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64).replace(/[. ]+$/, '');
  return `${safe || 'OpenDLE game'}${target === 'windows' ? '.exe' : ''}`;
}

/**
 * The Electron entry point of a bundled build.
 *
 * It starts the same small server a portable build's launcher starts and shows it in a window that
 * opens **fullscreen**, because that is what the game is: a game boots, not a website. No project
 * store, no editor APIs — the only thing this window can reach is the game folder.
 */
function electronMainScript({ title, slug }) {
  return `import { app, BrowserWindow, Menu, shell } from 'electron';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGameServer } from './server/game-serve.js';

if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-unsafe-webgpu');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  const features = new Set(app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean));
  features.add('Vulkan');
  app.commandLine.appendSwitch('enable-features', [...features].join(','));
}

const TITLE = ${JSON.stringify(title)};
const SLUG = ${JSON.stringify(slug)};
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const permissions = new Set(['pointerLock', 'fullscreen', 'keyboardLock', 'clipboard-sanitized-write']);

app.setName(TITLE);
app.setPath('userData', join(app.getPath('appData'), SLUG));

// A player never passes these; a test harness does, so it can drive the real game window. The hidden
// switch runs the game without ever showing it: a real window with a real GPU surface, invisible, so
// a test run cannot interrupt whatever else is happening on the machine.
const automationPort = process.argv.includes('--automation-port')
  ? process.argv[process.argv.indexOf('--automation-port') + 1] : null;
if (automationPort) app.commandLine.appendSwitch('remote-debugging-port', String(automationPort));
const hidden = process.argv.includes('--hidden') && !process.argv.includes('--show');

let gameWindow = null;
let server = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!gameWindow || gameWindow.isDestroyed()) return;
    if (gameWindow.isMinimized()) gameWindow.restore();
    gameWindow.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { server?.close().catch(() => {}); });
  start().catch(error => {
    console.error(\`\${TITLE} could not start: \${error.message}\`);
    app.exit(1);
  });
}

async function start() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  // No port argument: the server derives the game's own port from the slug, and the port *is* the
  // browser origin — the same port every launch is what makes settings and saves survive a restart.
  server = await startGameServer({ root: ROOT, slug: SLUG, open: false, log: message => console.log(message) });
  // A hidden automation window is never fullscreen: a fullscreen window is one the compositor is
  // entitled to put on screen, and an automation run must not do that to whoever is working there.
  gameWindow = new BrowserWindow({
    title: TITLE, width: 1280, height: 800, minWidth: 960, minHeight: 600,
    backgroundColor: '#0b0d10', show: false, autoHideMenuBar: true, skipTaskbar: hidden,
    fullscreen: !hidden, fullscreenable: !hidden,
    // An invisible window is throttled by Chromium, and a game that is throttled is not the game:
    // frames are what it is made of. This keeps a hidden window at full speed.
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      ...(hidden ? { backgroundThrottling: false } : {}) },
  });
  if (hidden) gameWindow.webContents.setAudioMuted(true);
  if (hidden) gameWindow.once('ready-to-show', () => console.log(\`Game window ready (hidden, audio muted: \${gameWindow.webContents.isAudioMuted()})\`));
  else gameWindow.once('ready-to-show', () => gameWindow.show());
  gameWindow.on('closed', () => { gameWindow = null; });
  const session = gameWindow.webContents.session;
  session.setPermissionRequestHandler((contents, permission, callback) =>
    callback(contents === gameWindow.webContents && URL.canParse(contents.getURL()) &&
      new URL(contents.getURL()).origin === new URL(server.url).origin && permissions.has(permission)));
  session.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    contents === gameWindow.webContents && requestingOrigin === new URL(server.url).origin && permissions.has(permission));
  const external = target => {
    if (target.startsWith('http://') || target.startsWith('https://')) shell.openExternal(target).catch(() => {});
  };
  gameWindow.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  const navigate = (event, target) => {
    if (!target.startsWith(server.url)) { event.preventDefault(); external(target); }
  };
  gameWindow.webContents.on('will-navigate', navigate);
  gameWindow.webContents.on('will-redirect', navigate);
  // F11 toggles fullscreen, the way a game window does; the main menu's own button does the same.
  gameWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') gameWindow.setFullScreen(!gameWindow.isFullScreen());
  });
  // The page is told it is an automation run so it never asks for fullscreen itself.
  await gameWindow.loadURL(automationPort ? \`\${server.url}?automation=1\` : server.url);
}
`;
}

/** The Electron app manifest: enough for the runtime to find its entry point. */
function electronAppManifest({ title, slug, gameVersion }) {
  // The app's version is the game's: that is what a player sees in the file properties and what an
  // update is compared against. The engine that built it is in `version.ini` and `build.json`.
  return `${JSON.stringify({
    name: slug, productName: title, version: gameVersion, private: true, type: 'module', main: 'main.js',
  }, null, 2)}\n`;
}

/** Starts the bundled executable; the mode is repaired when an unzip tool drops it. */
function bundledLaunchUnix(executable) {
  return `#!/bin/sh
set -eu
cd "$(dirname "$0")"
[ -x "./${executable}" ] || chmod +x "./${executable}"
exec "./${executable}" "$@"
`;
}

function bundledLaunchWindows(executable) {
  return `@echo off
cd /d "%~dp0"
if not exist "${executable}" (
  echo ${executable} is missing from this folder. Unzip the whole download before playing.
  pause
  exit /b 1
)
start "" "${executable}"
`;
}

/**
 * The README of a build that carries its own runtime.
 *
 * It says nothing about installing anything, because there is nothing to install — that is
 * the whole point of this build — and it says where saves go, because they do not land in
 * the folder the game was unzipped into.
 */
function bundledReadme({ title, slug, engineVersion, target, exportDate, executable }) {
  const windows = target === 'windows';
  // The profile directory, not a file: the player keeps its saves in the browser storage that
  // lives there (see `saveFileHost` in public/game/game.js), and no `data/project.json` is written.
  const profilePath = windows ? `%APPDATA%\\${slug}` : `~/.config/${slug}`;
  return `# ${title}

Standalone OpenDLE game. Exported ${exportDate} with OpenDLE: Studio ${engineVersion} for ${target}.

Nothing has to be installed: this folder carries its own runtime (Electron, which includes
Node.js and the Chromium browser the game draws with). No Node.js, no npm, no browser
download, and no internet connection is needed to play.

## Play

${windows
    ? `- **Double-click \`${executable}\`** (or \`launch.cmd\`).`
    : `- **Run \`./launch.sh\`**, or \`./${executable}\` directly. Unzip the whole folder first:
  the game needs the files beside the executable.`}

Nothing else in this folder has to be opened, moved or configured.

## Where the game is kept

- **The game itself:** \`resources/app\` — the player, the engine modules it imports and
  \`data/\` with the project, every level and one file per texture, sprite, sound and model.
- **Saves:** in the browser storage of the app's own profile, \`${profilePath}\` — outside the
  unzipped folder, so replacing the game with a newer build does not lose your progress, and the
  game still saves when it is installed somewhere read-only.

## What is inside

| Path | Contents |
| --- | --- |
| \`${executable}\` | The game: Electron with this project inside it |
| \`${windows ? 'launch.cmd' : 'launch.sh'}\` | The start script for this build |
| \`resources/app/index.html\`, \`resources/app/game.js\` | The game itself: main menu, options, levels, player |
| \`resources/app/shared/\` | Engine rules: runtime, physics, actors, ACS, events, sectors |
| \`resources/app/data/project.json\` | The document; the campaign and the assets sit beside it |
| \`resources/app/data/game.json\`, \`data/actors.json\` | The campaign and the actor table |
| \`resources/app/data/assets/\` | One file per texture, flat, sprite, sound and model |
| \`resources/app/server/game-serve.js\` | The local server that serves that folder |
| \`resources/app/version.ini\` | Two versions: \`[engine] e_version\` (the studio that made it) and \`[game] g_version\` (this game's release) |
| \`build.json\` | Build manifest: engine version, game version, Electron version, export date, every file and its SHA-256 |
| \`LICENSE\`, \`LICENSES.chromium.html\` | The OpenDLE: Studio license and the runtime's own notices |

## Limits

- Single-player only. The local server binds \`127.0.0.1\` on a free port and serves only this
  folder; there is no network or multiplayer support.
- The editor, its AI assistance and the MCP tooling are studio features and are absent here.
  This build plays the game; it cannot edit it. Redistribution follows \`LICENSE\`: shipping
  the OpenDLE runtime with your game is permitted and this license must travel with it;
  redistributing the build as an engine or editor product is not.
`;
}

function launchScriptWindows() {
  return `@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo This OpenDLE game requires Node.js 22 or newer.
  echo Install it from https://nodejs.org/ and run launch.cmd again.
  pause
  exit /b 1
)
node "server\\game-serve.js"
if errorlevel 1 pause
`;
}

function launchScriptUnix() {
  return `#!/bin/sh
set -eu
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || {
  printf 'This OpenDLE game requires Node.js 22 or newer.\\nInstall it from https://nodejs.org/ and run ./launch.sh again.\\n' >&2
  exit 1
}
exec node server/game-serve.js
`;
}

function noticeText() {
  return `OpenDLE game build: third-party browser runtime assets
=========================================================

The following libraries are bundled under public/vendor so the exported game can
render without an npm install. They are not part of the OpenDLE engine.

Electron - MIT License (bundled runtime builds only)
  Source: https://github.com/electron/electron
  Bundled files: the runtime beside resources/app, including LICENSES.chromium.html
  and LICENSE at the top of this folder. Electron carries Chromium, which ships with
  its own notices there.

three.js (r180) - MIT License
  Source: https://github.com/mrdoob/three.js
  Bundled files: vendor/three/*, vendor/three-addons/*
  License text: licenses/three-LICENSE.txt

StillWaterPool and OceanClearwater water shaders - MIT License
  License texts: licenses/threejs-water.txt and licenses/clearwater.txt

SFMT random number generator - BSD 3-Clause License
  License text: licenses/sfmt.txt

Rapier 3D (@dimforge/rapier3d-compat 0.19.3) - Apache License 2.0
  Source: https://github.com/dimforge/rapier.js
  Bundled files: vendor/rapier/rapier.mjs (WebAssembly module embedded)
  License text: https://www.apache.org/licenses/LICENSE-2.0
`;
}

function dosTimestamp(date) {
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export function createZipArchive(entries, when) {
  check(typeof zlib.crc32 === 'function', 'Portable builds need Node.js 22.2 or newer for CRC-32 support');
  check(entries.length <= 0xffff, 'ZIP entry count exceeds 65535');
  const stamp = dosTimestamp(when), local = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    check(entry.data.length <= 0xffffffff, `ZIP entry is too large: ${entry.path}`);
    const name = Buffer.from(entry.path, 'utf8');
    check(name.length <= 0xffff, `ZIP entry name is too long: ${entry.path}`);
    const crc = zlib.crc32(entry.data) >>> 0;
    const packed = zlib.deflateRawSync(entry.data, { level: 9 });
    const method = packed.length < entry.data.length ? 8 : 0;
    const body = method === 8 ? packed : entry.data;
    const header = Buffer.alloc(30), directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(stamp.time, 10);
    header.writeUInt16LE(stamp.date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(0, 28);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(0x0314, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x0800, 8);
    directory.writeUInt16LE(method, 10);
    directory.writeUInt16LE(stamp.time, 12);
    directory.writeUInt16LE(stamp.date, 14);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(body.length, 20);
    directory.writeUInt32LE(entry.data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt16LE(0, 30);
    directory.writeUInt16LE(0, 32);
    directory.writeUInt16LE(0, 34);
    directory.writeUInt16LE(0, 36);
    directory.writeUInt32LE(((0o100000 | entry.mode) << 16) >>> 0, 38);
    directory.writeUInt32LE(offset, 42);
    local.push(header, name, body);
    central.push(directory, name);
    offset += header.length + name.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  check(offset <= 0xffffffff && directory.length <= 0xffffffff, 'Portable build archive exceeds the ZIP size limit');
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...local, directory, end]);
}

function zip64Extra(values) {
  const extra = Buffer.alloc(4 + values.length * 8);
  extra.writeUInt16LE(0x0001, 0);
  extra.writeUInt16LE(values.length * 8, 2);
  values.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + index * 8));
  return extra;
}

function localHeader({ name, flags, method, stamp, crc, compressed, size, zip64 }) {
  const header = Buffer.alloc(30);
  const extra = zip64 ? zip64Extra([size, compressed]) : Buffer.alloc(0);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(zip64 ? 45 : 20, 4);
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(stamp.time, 10);
  header.writeUInt16LE(stamp.date, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(zip64 ? ZIP32_MAX : compressed, 18);
  header.writeUInt32LE(zip64 ? ZIP32_MAX : size, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, name, extra]);
}

function centralRecord({ name, flags, method, stamp, crc, compressed, size, offset, mode }) {
  const wide = [];
  if (size >= ZIP32_MAX) wide.push(size);
  if (compressed >= ZIP32_MAX) wide.push(compressed);
  if (offset >= ZIP32_MAX) wide.push(offset);
  const extra = wide.length ? zip64Extra(wide) : Buffer.alloc(0);
  const record = Buffer.alloc(46);
  record.writeUInt32LE(0x02014b50, 0);
  record.writeUInt16LE(wide.length ? 0x032d : 0x0314, 4);
  record.writeUInt16LE(wide.length ? 45 : 20, 6);
  record.writeUInt16LE(flags, 8);
  record.writeUInt16LE(method, 10);
  record.writeUInt16LE(stamp.time, 12);
  record.writeUInt16LE(stamp.date, 14);
  record.writeUInt32LE(crc, 16);
  record.writeUInt32LE(Math.min(compressed, ZIP32_MAX), 20);
  record.writeUInt32LE(Math.min(size, ZIP32_MAX), 24);
  record.writeUInt16LE(name.length, 28);
  record.writeUInt16LE(extra.length, 30);
  record.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38);
  record.writeUInt32LE(Math.min(offset, ZIP32_MAX), 42);
  return Buffer.concat([record, name, extra]);
}

function endRecords(count, directorySize, directoryOffset) {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(count, 0xffff), 8);
  end.writeUInt16LE(Math.min(count, 0xffff), 10);
  end.writeUInt32LE(Math.min(directorySize, ZIP32_MAX), 12);
  end.writeUInt32LE(Math.min(directoryOffset, ZIP32_MAX), 16);
  if (count < 0xffff && directorySize < ZIP32_MAX && directoryOffset < ZIP32_MAX) return end;
  const record = Buffer.alloc(56), locator = Buffer.alloc(20);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(0x032d, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(directorySize), 40);
  record.writeBigUInt64LE(BigInt(directoryOffset), 48);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(directoryOffset + directorySize), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([record, locator, end]);
}

function closedEarly() {
  return new Error('The build download was closed before it finished');
}

function drained(stream) {
  return new Promise((resolveDrain, reject) => {
    const cleanup = () => { stream.off('drain', onDrain); stream.off('close', onClose); stream.off('error', onError); };
    const onDrain = () => { cleanup(); resolveDrain(); };
    const onClose = () => { cleanup(); reject(closedEarly()); };
    const onError = error => { cleanup(); reject(error); };
    stream.on('drain', onDrain);
    stream.on('close', onClose);
    stream.on('error', onError);
  });
}

/**
 * Writes a ZIP to a stream one entry at a time, honouring back-pressure.
 *
 * Small entries are compressed in memory, like `createZipArchive`; a large file is read from disk
 * in chunks and described by a data descriptor once its CRC and size are known. ZIP64 records are
 * written only where a size, an offset or the entry count needs them, so a normal build stays a
 * plain ZIP. Resolves with the archive's byte length; the caller ends the stream.
 */
export async function writeZipStream(entries, when, output) {
  check(typeof zlib.crc32 === 'function', 'Portable builds need Node.js 22.2 or newer for CRC-32 support');
  const stamp = dosTimestamp(when), central = [];
  let offset = 0;
  const put = async chunk => {
    if (output.destroyed) throw closedEarly();
    offset += chunk.length;
    if (!output.write(chunk)) await drained(output);
  };
  for (const entry of entries) {
    const name = Buffer.from(entry.path, 'utf8');
    check(name.length <= 0xffff, `ZIP entry name is too long: ${entry.path}`);
    const start = offset, mode = entry.mode ?? 0o644;
    if (entry.data || entry.size <= STREAM_ENTRY_BYTES) {
      const data = entry.data || await readFile(entry.file);
      check(data.length === entry.size, `${entry.path} changed while the build was being made`);
      const crc = zlib.crc32(data) >>> 0;
      const packed = await deflateRaw(data, { level: 9 });
      const method = packed.length < data.length ? 8 : 0;
      const body = method === 8 ? packed : data;
      const fields = { name, flags: 0x0800, method, stamp, crc, compressed: body.length, size: data.length };
      await put(localHeader({ ...fields, zip64: data.length >= ZIP32_MAX || body.length >= ZIP32_MAX }));
      await put(body);
      central.push(centralRecord({ ...fields, offset: start, mode }));
      continue;
    }
    const method = STORED_EXTENSIONS.has(extname(entry.path).slice(1).toLowerCase()) ? 0 : 8;
    // Deflate can grow incompressible data a little, so the wide form is chosen with room to spare.
    const zip64 = entry.size >= ZIP32_MAX - Math.ceil(entry.size / 1024) - MiB;
    const flags = 0x0808;
    await put(localHeader({ name, flags, method, stamp, crc: 0, compressed: 0, size: 0, zip64 }));
    let crc = 0, size = 0, compressed = 0;
    const measure = new Transform({
      transform(chunk, _encoding, done) { crc = zlib.crc32(chunk, crc); size += chunk.length; done(null, chunk); },
    });
    const forward = new Writable({
      write(chunk, _encoding, done) { compressed += chunk.length; put(chunk).then(() => done(), done); },
    });
    const stages = [createReadStream(entry.file, { highWaterMark: MiB }), measure];
    if (method === 8) stages.push(zlib.createDeflateRaw({ level: 6 }));
    await pipeline(...stages, forward);
    check(size === entry.size, `${entry.path} changed while the build was being made`);
    check(zip64 || compressed < ZIP32_MAX, `ZIP entry is too large: ${entry.path}`);
    crc >>>= 0;
    const descriptor = Buffer.alloc(zip64 ? 24 : 16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    if (zip64) { descriptor.writeBigUInt64LE(BigInt(compressed), 8); descriptor.writeBigUInt64LE(BigInt(size), 16); }
    else { descriptor.writeUInt32LE(compressed, 8); descriptor.writeUInt32LE(size, 12); }
    await put(descriptor);
    central.push(centralRecord({ name, flags, method, stamp, crc, compressed, size, offset: start, mode }));
  }
  const directoryOffset = offset;
  let directorySize = 0;
  for (const record of central) { directorySize += record.length; await put(record); }
  await put(endRecords(central.length, directorySize, directoryOffset));
  return offset;
}

export async function createPortableBuild({
  project, projectJson, version, gameVersion = null, platform = 'portable', runtime = 'portable',
  now = new Date(), root = engineRoot, limits = {}, electronDist = null, electronVersion = null, readAsset = null,
  assetSource = null,
} = {}) {
  const kind = checkRuntime(runtime);
  const bounds = checkLimits(limits);
  const target = checkPlatform(platform);
  if (kind === 'bundled') checkBundledTarget(target);
  const engineVersion = checkVersion(version);
  const exportedAt = checkDate(now);
  check(typeof zlib.crc32 === 'function', 'Portable builds need Node.js 22.2 or newer for CRC-32 support');
  const document = projectDocument(projectJson, project, bounds.maxBytes);
  // The game's own release number travels with the game: the engine version says which studio build
  // produced the folder, the game version says which release of *this* game it is. A project that
  // has never set one exports as the version a game starts life at.
  const gameRelease = checkVersion(gameVersion ?? gameVersionOf(document.project));
  const title = projectTitle(project, document.project);
  const slug = slugifyTitle(title);
  const nodeModules = join(root, 'node_modules');
  const collector = createCollector(bounds);
  for (const directory of ['server', 'shared', 'public']) {
    check(existsSync(join(root, directory)), `Missing portable build source directory: ${directory}`);
  }
  if (kind === 'bundled') {
    check(typeof electronDist === 'string' && existsSync(join(electronDist, 'version')),
      'A bundled build needs an unpacked Electron runtime. Call resolveDist() from server/electron-runtime.js and pass its directory as electronDist.');
  }

  // A bundled build is an Electron app, so the game sits in `resources/app` beside the
  // runtime the way Electron looks for it; a portable build is served from its own root.
  const appRoot = kind === 'bundled' ? `${slug}/resources/app` : slug;
  const add = (relative, contents, mode) => collector.add(`${appRoot}/${relative}`, contents, mode);

  // The game, and only the game: the player page and the engine modules it imports, the renderer
  // libraries it loads, and the project split into a small document plus its payload files.
  const modules = gameModuleClosure(root);
  const virtualMesh = modules.some(({ data }) =>
    importSpecifiers(data.toString('utf8')).some(spec => spec.startsWith('/vendor/virtual-mesh/')));
  if (virtualMesh) await buildVirtualMeshRuntime();
  const virtualMeshCache = virtualMeshBuildFiles(root, document.project);
  for (const file of modules) add(file.path, file.data, 0o644);
  for (const file of gameVendorFiles(root, { packagesDir: nodeModules, virtualMesh })) add(file.path, file.data, 0o644);
  // `assetSource` names the file a payload lives in, so it is streamed into the archive instead of
  // read here; `readAsset` hands the bytes over and suits a caller that already holds them.
  const read = assetSource ? path => { const file = assetSource(path); return file ? { file } : null; } : readAsset;
  const data = gameDataFiles(document.project, { revision: document.revision, read });
  add('data/project.json', documentBytes(data.document), 0o644);
  for (const file of data.files) add(file.path, file.bytes, 0o644);
  for (const file of virtualMeshCache) add(file.path, file.data, 0o644);
  add('licenses/three-LICENSE.txt', readSource(join(nodeModules, 'three', 'LICENSE')));
  add('licenses/threejs-water.txt', readSource(join(root, 'Docs', 'licenses', 'threejs-water.txt')));
  add('licenses/clearwater.txt', readSource(join(root, 'Docs', 'licenses', 'clearwater.txt')));
  add('licenses/sfmt.txt', readSource(join(root, 'Docs', 'licenses', 'sfmt.txt')));
  add('licenses/THIRD-PARTY-NOTICES.txt', noticeText());
  add('version.ini', gameVersionFile({ engine: engineVersion, game: gameRelease }));
  add('LICENSE', readSource(join(root, 'LICENSE')));

  const executable = kind === 'bundled' ? gameExecutableName(title, target) : null;
  if (kind === 'bundled') {
    // The runtime is copied as Electron ships it; only the executable is renamed so the
    // unzipped folder reads as a game rather than as a browser. `default_app.asar` is left
    // out: it is the placeholder app Electron shows when it was not given one.
    for (const name of listFiles(electronDist)) {
      if (name === 'resources/default_app.asar' || name.startsWith('.complete')) continue;
      const renamed = name === 'electron' || name === 'electron.exe' ? executable : name;
      // The runtime sits beside `resources/`, not inside it, so these bypass the app prefix.
      const source = join(electronDist, name);
      check(existsSync(source), `Missing portable build source: ${source}. Install dependencies and run the export from a full OpenDLE checkout.`);
      collector.add(`${slug}/${renamed}`, { file: source }, fileMode(source));
    }
    add('main.js', electronMainScript({ title, slug }));
    add('package.json', electronAppManifest({ title, slug, gameVersion: gameRelease }));
    // One launcher, for the platform the runtime was built for: a shell script inside a Windows
    // build would only be a file that cannot run.
    if (target === 'windows') collector.add(`${slug}/launch.cmd`, bundledLaunchWindows(executable), 0o644);
    else collector.add(`${slug}/launch.sh`, bundledLaunchUnix(executable), 0o755);
  } else {
    collector.add(`${slug}/launch.cmd`, launchScriptWindows());
    collector.add(`${slug}/launch.sh`, launchScriptUnix(), 0o755);
  }
  collector.add(`${slug}/README.md`, readmeText({
    title, slug, engineVersion, target, exportDate: exportedAt.toISOString(), runtime: kind, executable,
  }));

  const listed = collector.entries();
  const manifest = {
    format: kind === 'bundled' ? 'opendle-bundled-build/1' : 'opendle-portable-build/1',
    engine: { name: 'OpenDLE: Studio', version: engineVersion },
    project: { title, slug, version: gameRelease },
    exportDate: exportedAt.toISOString(),
    target,
    runtime: kind === 'bundled'
      ? { kind, electron: electronVersion || null, application: `${appRoot}/main.js`, executable: `${slug}/${executable}` }
      : { kind },
    manifest: `${slug}/build.json`,
    entry: {
      page: `${appRoot}/index.html`,
      server: `${appRoot}/server/game-serve.js`,
      data: `${appRoot}/data/project.json`,
    },
    // What the game is made of, so a person (or a bug report) can see the layout without unzipping:
    // the campaign and the actor table keep their own files, and every asset is a file of its own.
    game: {
      data: { document: `${appRoot}/data/project.json`, sections: data.document.sections || {},
        assets: `${appRoot}/data/assets` },
      assetFiles: data.files.length, splitAssets: data.assets, inlineAssets: data.inline,
      virtualMeshCache: virtualMeshCache.length > 0,
      editor: false,
    },
    launchers: kind === 'bundled'
      ? { [target]: `${slug}/${target === 'windows' ? 'launch.cmd' : 'launch.sh'}` }
      : { windows: `${slug}/launch.cmd`, unix: `${slug}/launch.sh` },
    requirements: kind === 'bundled'
      ? { install: 'nothing: the game carries its own runtime', os: target === 'windows' ? 'Windows 10 or newer' : 'Linux (x64)' }
      : { node: '>=22.2', browser: 'Chromium-based browser for app mode; other browsers open in a tab' },
    fileCount: listed.length,
    totalBytes: listed.reduce((sum, entry) => sum + entry.size, 0),
    files: [],
  };
  for (const entry of listed) manifest.files.push({ path: entry.path, size: entry.size, sha256: await entryDigest(entry) });
  collector.add(`${slug}/build.json`, `${JSON.stringify(manifest, null, 2)}\n`);

  const entries = collector.entries();
  for (const entry of entries) assertSafeBuildPath(entry.path);
  return {
    filename: `${slug}-${engineVersion}-${target}${kind === 'bundled' ? '-app' : ''}.zip`,
    files: entries.map(entry => ({ path: entry.path, size: entry.size })),
    manifest,
    /** Streams the archive into `output` (an HTTP response or a file) and resolves with its length. */
    write: output => writeZipStream(entries, exportedAt, output),
    /** The whole archive in memory, for tests and small builds only. */
    async toBuffer() {
      const chunks = [];
      await writeZipStream(entries, exportedAt, new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } }));
      return Buffer.concat(chunks);
    },
  };
}
