import express from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolve, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ProjectStore, projectSlug } from './store.js';
import { validateProject } from '../shared/project.js';
import { LIMITS } from '../shared/limits.js';
import { applyTool, toolDefinitions } from './tools.js';
import { compactToolText } from './payload-compact.js';
import { proposeChanges } from './deepseek.js';
import { runAgentTurn } from './agent.js';
import { createAiSettings } from './ai-settings.js';
import { importWad } from './import.js';
import { readWad } from '../shared/wad.js';
import { openLocalBrowser } from './browser.js';
import { openStudioWindow } from './studio-launcher.js';
import { readEngineVersion } from './version.js';
import { packageLibrary, localWadBytes, readLocalPackage, readPackageArchive, inspectPackage, importPackage } from './packages.js';
import { scanLocalMaps, readLocalMapFile, localArchive, describeScan } from './local-maps.js';
import { compiledMapAssets, describeAssets } from './bsp-textures.js';
import { bakeChannels, previewChannels } from './material-bake.js';
import { buildDocs, docsAreStale } from '../scripts/docs.js';
import { bspInfo, parseBsp } from '../shared/bsp.js';
import { createImportCache, importCacheFingerprint, importCacheKey, directorySignature } from './import-cache.js';
import { createPortableBuild, createZipArchive } from './export-build.js';
import { resolveDist } from './electron-runtime.js';
import { projectZipEntries } from './project-folder.js';
import { readProjectArchive } from './project-archive.js';
import { loadGzdoomActors } from './actor-sources.js';
import { contentSecurityPolicy } from './export-launcher.js';
import { createPlaytestLogStore, DEFAULT_LOG_DIRECTORY, DEFAULT_PLACEHOLDER_DIRECTORY } from './playtest-logs.js';
import { isLogId, normalizeLogEntry, LOG_LIMITS } from '../shared/playtest-log.js';
import { fetchShadertoy } from './shadertoy.js';
import { shaderLibraryPayload } from './shader-library.js';
import { fetchAddon } from './addons.js';
import { addonFile, projectAddons } from '../shared/addons.js';
import { scriptletFiles } from './scriptlets.js';
import { createPixiEditorBridge, PIXIEDITOR_KINDS } from './pixieditor.js';
import { buildVirtualMeshRuntime } from '../tools/build-virtual-mesh.mjs';
import { createVirtualMeshBakeService } from './virtual-mesh-bake.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The policy for the studio page, hashed from the page itself.
 *
 * The hash was written out by hand once, so editing the inline import map — which is what naming a
 * new vendored package does — silently broke the whole editor behind a CSP violation, with an empty
 * window as the only symptom. `contentSecurityPolicy` already does this for the exported build; the
 * studio uses it too, and caches against the file's mtime so the header costs one stat a request.
 */
let cachedPolicy = { mtime: -1, value: '' };
function studioPolicy() {
  const file = resolve(root, 'public', 'index.html');
  const mtime = statSync(file).mtimeMs;
  if (cachedPolicy.mtime !== mtime) cachedPolicy = { mtime, value: contentSecurityPolicy(readFileSync(file, 'utf8')) };
  return cachedPolicy.value;
}
/** The generated documentation site; built on demand, never checked in. */
const docsDirectory = resolve(root, 'public', 'docs');
function equal(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createApp({
  store = new ProjectStore(resolve(root, 'data/project.json')),
  token = randomBytes(32).toString('hex'),
  apiKey = process.env.DEEPSEEK_API_KEY,
  model = process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  fetchImpl = fetch,
  // Where a key or model typed in the Agent window is kept. Inside `data/`, which git ignores.
  aiSettingsFile = resolve(root, 'data/ai-settings.json'),
  projectsDir = resolve(root, 'Projects'),
  openBrowser = openLocalBrowser,
  openWindow = openStudioWindow,
  versionFile = resolve(root, 'version.ini'),
  scriptletsDir = resolve(root, 'scriptlets'),
  importCache,
  playtestLogs = createPlaytestLogStore({ directory: resolve(root, DEFAULT_LOG_DIRECTORY) }),
  // Every object that had to be drawn as a grey placeholder — no artwork, no model, only a
  // collider — is recorded here. It is the fastest way to answer "why does the map look
  // wrong": one file lists each such object with its name, type and position.
  placeholderLogs = createPlaytestLogStore({ directory: resolve(root, DEFAULT_PLACEHOLDER_DIRECTORY) }),
  // Editable copies of the project's artwork, written out for PixiEditor. Outside
  // `Projects/` on purpose: these are scratch files, not a second copy of the game.
  pixiEditor = createPixiEditorBridge({ directory: resolve(root, 'data/pixieditor') }),
} = {}) {
  readEngineVersion(versionFile);
  // One palette hunt per Projects folder, not one per map: a folder of Half-Life maps all want the
  // same halflife.wad, and reading it per import is seconds of wasted work.
  // The environment is the fallback; what the Agent window saves wins, and is read on every request
  // so a key change applies without restarting the studio.
  const aiSettings = createAiSettings({ file: aiSettingsFile, apiKey, model });
  const virtualMeshBake = createVirtualMeshBakeService({ directory: resolve(root, 'data/virtual-mesh-cache') });
  const paletteCacheForMaps = new Map();
  // Where a texture may come from besides the map: the archives and WAD3s under Projects/, indexed
  // once and reused, so a level of a hundred textures does not re-list `pak0.pk3` for each of them.
  const textureSourceCache = { sources: new Map(), archives: new Map(), wads: new Map() };
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const host = req.headers.host;
    if (!host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return res.status(403).json({ error: 'Only localhost access is supported' });
    if ((req.headers.origin && req.headers.origin !== `http://${host}`) || req.headers['sec-fetch-site'] === 'cross-site') {
      return res.status(403).json({ error: 'Cross-origin requests are not allowed' });
    }
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': studioPolicy(),
    });
    next();
  });
  app.get('/api/session', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ token, deepseekConfigured: aiSettings.view().configured, model: aiSettings.model() });
  });
  // The shader library: every folder under `shaders/`, one shader each, read on request so editing a
  // folder shows up in the studio without restarting it.
  app.get('/api/shaders', (req, res) => {
    try {
      const library = shaderLibraryPayload(resolve(root, 'shaders'));
      res.set('Cache-Control', 'no-store').json(library);
    } catch (error) { res.status(500).json({ error: error.message }); }
  });
  app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ service: 'OpenDLE', version: readEngineVersion(versionFile) });
  });
  // Importing a shader from a Shadertoy link: the page is read here because the studio's
  // own content policy only lets it talk to this server.
  app.get('/api/shadertoy', async (req, res) => {
    try {
      const result = await fetchShadertoy(req.query.link || req.query.id, { fetchImpl });
      res.json(result);
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  app.get('/api/license', (req, res) => {
    const text = readFileSync(resolve(root, 'LICENSE'), 'utf8');
    res.set('Cache-Control', 'no-store').json({
      id: 'opendle-studio-commercial-1.0', text,
      sha256: createHash('sha256').update(text).digest('hex'),
    });
  });
  app.use(['/api', '/mcp'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // An addon's own script is loaded with `import()`, which cannot carry a header — so its files
    // are as public as the editor's own: served by this origin, from this project, and read over
    // 127.0.0.1 only, exactly like `/public`. Everything else needs the token. `req.path` is
    // relative to the mount, so it starts at `/addons/`.
    if (req.method === 'GET' && /^\/addons\/[^/]+\/.+/.test(req.path)) return next();
    if (req.method === 'GET' && /^\/export\/download\/[\da-f]{64}$/.test(req.path)) return next();
    if (!equal(req.headers.authorization || '', `Bearer ${token}`)) return res.status(401).json({ error: 'A valid local bearer token is required' });
    next();
  });
  // Imports are whole archives (see shared/limits.js); the body limit follows them.
  const archiveLimit = `${LIMITS.archiveBytes / (1024 * 1024)}mb`;
  app.use(express.json({ limit: archiveLimit }));
  app.post('/api/virtual-mesh/bake', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json(await virtualMeshBake.bake(req.body));
    } catch (error) {
      res.status(error.status === 400 ? 400 : 500).json({ error: `Virtual-mesh bake failed: ${error.message}` });
    }
  });
  app.get('/api/scriptlets', (req, res) => {
    res.json({ directory: 'scriptlets', files: scriptletFiles(scriptletsDir) });
  });
  let browserBusy = false;
  for (const [route, open] of [['/api/open-browser', openBrowser], ['/api/open-window', openWindow]]) {
    app.post(route, async (req, res) => {
      if (browserBusy) return res.status(429).json({ error: 'An editor window launch is already in progress' });
      browserBusy = true;
      try {
        const port = req.socket.localPort;
        const url = `http://127.0.0.1:${port}/`;
        await open(url);
        res.json({ url });
      } finally { browserBusy = false; }
    });
  }
  // PixiEditor: the project's bitmap artwork goes out as a PNG in a scratch folder and
  // comes back through the same file. The client sends the asset itself (it holds the
  // edit that may not be saved yet), so opening never depends on a save round trip.
  // Both values come from the store's identity: `snapshot()` was cloning the whole campaign
  // (hundreds of megabytes for an imported full game) twice just to read a slug.
  const pixiProject = () => {
    const { projectId, title } = store.identity();
    return projectId || projectSlug(title || 'project');
  };
  app.get('/api/pixieditor', (req, res) => res.json({ ...pixiEditor.status(), kinds: PIXIEDITOR_KINDS }));
  /**
   * The engine documentation.
   *
   * `public/docs` is generated, not checked in: it is built on first start and healed here if it
   * has been deleted, so the menu entry always opens a site rather than a 404.
   */
  // A site older than the pages it is built from is rebuilt before it is served: otherwise a doc
  // edited after the first start, or a module comment the reference is read from, stayed stale on
  // disk for ever and the reader saw documentation of an earlier build. The check is a stat per
  // source and is only done when the site is actually asked for.
  app.use('/docs', (req, res, next) => {
    if (req.path.endsWith('.css') || req.path.endsWith('.js') || req.path.endsWith('.png') || req.path.endsWith('.jpg')) return next();
    try { if (docsAreStale({ out: docsDirectory, base: root })) buildDocs({ out: docsDirectory, base: root, quiet: true }); }
    catch (error) { console.warn(`Engine docs were not rebuilt: ${error.message}`); }
    next();
  });
  app.use('/docs', express.static(docsDirectory, { index: 'index.html' }));
  app.use('/docs', (req, res) => {
    // The fallback exists to *build* a site that is not there yet, not to answer for every path
    // inside it: a renamed asset came back as the front page with `200 text/html`, so the browser
    // reported a MIME error instead of a missing file and the docs page lost its script silently.
    const index = resolve(docsDirectory, 'index.html');
    const known = resolve(docsDirectory, `.${req.path}`);
    if (existsSync(known) && !known.endsWith('/')) return res.sendFile(known);
    try {
      buildDocs({ out: docsDirectory, base: root, quiet: true });
      if (!existsSync(index)) return res.status(404).json({ error: 'The documentation site is empty' });
      if (req.path !== '/' && !existsSync(known)) return res.status(404).json({ error: `No documentation page at ${req.path}` });
      return res.sendFile(index);
    } catch (error) {
      return res.status(500).json({ error: `The documentation could not be built: ${error.message}` });
    }
  });

  /**
   * Resamples a material's maps.
   *
   * The browser draws materials but cannot decode a PNG by hand, so the pixels are resampled here,
   * where there is a decoder: `size` bakes the set the project keeps, `preview` makes the editor's
   * cheap copies. Both answer data URLs the client stores as ordinary image assets.
   */
  app.post('/api/materials/resample', express.json({ limit: '64mb' }), (req, res) => {
    const { channels = {}, size, mode = 'bake' } = req.body || {};
    if (!channels || typeof channels !== 'object') return res.status(400).json({ error: 'A material needs its maps' });
    try {
      const images = mode === 'preview' ? previewChannels(channels, Number(size)) : bakeChannels(channels, Number(size));
      return res.json({ channels: images });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });
  app.post('/api/pixieditor/open', async (req, res) => {
    try {
      res.json({ ...(await pixiEditor.open(pixiProject(), req.body?.asset)), available: true });
    } catch (error) {
      res.status(400).json({ error: error.message, ...(error.path ? { path: error.path, available: false } : {}) });
    }
  });
  app.post('/api/pixieditor/reload', (req, res) => {
    try {
      res.json(pixiEditor.reload(pixiProject(), req.body?.asset));
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  /**
   * What is in the Projects folder, for the map import.
   *
   * The file picker can only offer what the operating system shows it, and a compiled map is not a
   * file the importer reads — so the studio lists the folder itself and says, per file, what it is.
   * A `.map` source found here (even inside a `.pk3`) can then be imported without a file dialog.
   */
  app.get('/api/local-maps', async (req, res) => {
    try {
      const scan = await scanLocalMaps(projectsDir);
      res.json({ ...scan, summary: describeScan(scan) });
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  /**
   * The map the browser named, ready to import.
   *
   * A `.map` comes back as its own text, which the client parses; a compiled `.bsp` comes back as
   * the brushes it *is*, parsed here because the reader is shared code the server already has. Both
   * answers are the same shape, so the importer has one path.
   */
  /** A compiled map, its brushes and the artwork it names, in the shape the importer expects. */
  async function compiledMapPayload(bytes, name, { relativePath = '', archive = null } = {}) {
    const parsed = parseBsp(bytes, { name });
    // The artwork comes with it: embedded in the map (Quake, Half-Life) or beside it in the archive
    // that holds it (Quake 2/3). A map whose pictures cannot be found still imports, and says so.
    const artwork = await compiledMapAssets({
      bytes, info: bspInfo(bytes), parsed, root: projectsDir, relativePath, archive,
      exclude: archive?.file ?? null, paletteCache: paletteCacheForMaps, sourceCache: textureSourceCache,
    });
    const imported = describeAssets(artwork.assets);
    return {
      name, parsed, assets: artwork.assets, materials: Object.fromEntries(artwork.materials),
      warnings: [...artwork.warnings, ...(imported ? [`${name}: ${imported} imported`] : [])],
    };
  }
  app.get('/api/local-maps/source', async (req, res) => {
    try {
      const path = req.query.path, entry = req.query.entry ? String(req.query.entry) : null;
      const file = await readLocalMapFile(projectsDir, path, entry);
      if (file.kind !== 'bsp') { res.type('text/plain; charset=utf-8').send(file.text); return; }
      res.json(await compiledMapPayload(file.bytes, file.name,
        { relativePath: String(path || ''), archive: entry ? localArchive(projectsDir, path) : null }));
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  /**
   * A compiled map the person picked in a file dialog rather than found in the folder.
   *
   * The file is not on disk here, but everything else is the same: the brushes, and the artwork
   * embedded in the map or a palette the Projects folder already had. An archive cannot follow it —
   * a picked `.pk3` goes to the folder browser instead, which is where its textures are.
   */
  app.post('/api/local-maps/parse', express.raw({ type: 'application/octet-stream', limit: archiveLimit }), async (req, res) => {
    try {
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || !bytes.length) { res.status(400).json({ error: 'No map file was sent' }); return; }
      const name = String(req.query.name || 'map.bsp').slice(0, 200);
      res.json(await compiledMapPayload(bytes, name));
    } catch (error) { res.status(400).json({ error: error.message }); }
  });
  // Every WAD under Projects/, at any depth: one level of a mod's `maps/` folder used to be
  // invisible here for the same reason a `.bsp` was invisible to the map import — the library only
  // looked at the top of the folder.
  app.get('/api/wads', (req, res) => {
    res.json({ files: packageLibrary(projectsDir).wads });
  });
  function localWad(name) {
    if (typeof name !== 'string' || !/\.wad$/i.test(name)) throw new Error('Invalid WAD filename');
    const base = resolve(projectsDir);
    const file = resolve(base, name);
    if (!file.startsWith(`${base}${sep}`)) throw new Error('Invalid WAD filename');
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || info.isSymbolicLink() || info.size > LIMITS.archiveBytes) {
      throw new Error(`WAD is missing or exceeds ${LIMITS.archiveBytes / (1024 * 1024)} MiB`);
    }
    return readFileSync(file);
  }
  app.get('/api/wads/:name/maps', (req, res) => {
    const buffer = localWad(req.params.name);
    res.json({ maps: readWad(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)).maps });
  });
  const fullGameImport = scope => {
    if (scope !== undefined && !['game', 'level'].includes(scope)) throw new Error('Import scope must be game or level');
    return scope !== 'level';
  };
  const cache = importCache === null ? null : importCache || createImportCache({
    directory: resolve(root, 'data/import-cache'), fingerprint: importCacheFingerprint(root),
  });
  const fresh = query => query.fresh === '1' || query.fresh === 'true';
  const fileStamp = name => {
    const info = statSync(resolve(projectsDir, name), { throwIfNoEntry: false });
    return info?.isFile() ? `${name}:${info.size}:${info.mtimeMs}` : `${name}:missing`;
  };
  // GZDoom's own actor definitions (from a local gzdoom.pk3) make imported
  // monsters and weapons run their real state machines.
  function actorContext() {
    const gzdoom = loadGzdoomActors(projectsDir);
    return gzdoom.available
      ? { actorSources: gzdoom.sources, dehacked: gzdoom.dehacked, sndInfoSources: gzdoom.sndinfo }
      : {};
  }
  app.post('/api/import/local-wad', (req, res) => {
    const bytes = localWad(req.body.name), options = { fullGame: fullGameImport(req.body.scope), title: req.body.name.replace(/\.wad$/i, '') };
    const key = importCacheKey(['wad', createHash('sha256').update(bytes).digest('hex'), req.body.map ?? '', options.fullGame, options.title]);
    const cached = fresh(req.body) ? null : cache?.get(key);
    const result = cached || importWad(bytes, req.body.map, { ...options, ...actorContext() });
    if (!cached) cache?.set(key, result);
    res.json({ ...result, cached: cached?.cached || null });
  });
  app.post('/api/import/wad', express.raw({ type: 'application/octet-stream', limit: archiveLimit }), (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new Error('Expected a binary WAD body');
    const options = { fullGame: fullGameImport(req.query.scope) };
    const key = importCacheKey(['wad', createHash('sha256').update(req.body).digest('hex'), req.query.map ?? '', options.fullGame, null]);
    const cached = fresh(req.query) ? null : cache?.get(key);
    const result = cached || importWad(req.body, req.query.map, { ...options, ...actorContext() });
    if (!cached) cache?.set(key, result);
    res.json({ ...result, cached: cached?.cached || null });
  });
  app.get('/api/packages', (req, res) => res.json(packageLibrary(projectsDir)));
  app.post('/api/packages/inspect', async (req, res) => res.json(inspectPackage(await readLocalPackage(projectsDir, req.body.name))));
  app.post('/api/packages/upload/inspect', express.raw({ type: 'application/octet-stream', limit: archiveLimit }), async (req, res) =>
    res.json(inspectPackage(await readPackageArchive(req.body))));
  app.post('/api/import/local-package', async (req, res) => {
    const source = resolve(projectsDir, String(req.body.name || ''));
    const signature = statSync(source, { throwIfNoEntry: false })?.isDirectory() ? directorySignature(source) : fileStamp(req.body.name);
    const options = { map: req.body.map, paths: req.body.paths, fullGame: fullGameImport(req.body.scope),
      base: req.body.base ? fileStamp(req.body.base) : null };
    const key = importCacheKey(['package', req.body.name, signature, options]);
    const cached = fresh(req.body) ? null : cache?.get(key);
    if (cached) return res.json({ ...cached, cached: cached.cached || null });
    const files = await readLocalPackage(projectsDir, req.body.name);
    const result = importPackage(files, { map: req.body.map, paths: req.body.paths,
      fullGame: options.fullGame, projectsDir, packageName: req.body.name,
      baseBytes: req.body.base ? localWadBytes(projectsDir, req.body.base) : undefined });
    cache?.set(key, result);
    res.json({ ...result, cached: null });
  });
  app.post('/api/import/package', express.raw({ type: 'application/octet-stream', limit: archiveLimit }), async (req, res) => {
    const files = await readPackageArchive(req.body);
    const inspection = inspectPackage(files);
    const indices = typeof req.query.images === 'string' && req.query.images ? req.query.images.split(',') : [];
    if (indices.some(index => !/^\d+$/.test(index) || !inspection.images[Number(index)])) throw new Error('Invalid package image selection');
    const options = { map: req.query.map, paths: indices.map(index => inspection.images[Number(index)]),
      fullGame: fullGameImport(req.query.scope), base: req.query.base ? req.query.base : null };
    const key = importCacheKey(['package-upload', createHash('sha256').update(req.body).digest('hex'), options]);
    const cached = fresh(req.query) ? null : cache?.get(key);
    const result = cached || importPackage(files, { map: req.query.map, paths: options.paths,
      fullGame: options.fullGame, projectsDir, packageName: req.query.name,
      baseBytes: req.query.base ? localWadBytes(projectsDir, req.query.base) : undefined });
    if (!cached) cache?.set(key, result);
    res.json({ ...result, cached: cached?.cached || null });
  });
  app.get('/api/import-cache', (req, res) => {
    const files = cache?.files() || [];
    res.set('Cache-Control', 'no-store').json({ enabled: Boolean(cache), ...(cache?.stats() || {}),
      entries: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0) });
  });
  app.delete('/api/import-cache', (req, res) => {
    cache?.clear();
    res.json({ cleared: Boolean(cache) });
  });
  const exportBuildFor = async (project, query) => {
    // `bundled` puts a copy of Electron in the zip, so the game runs on a machine with no
    // Node.js and no browser. Resolving that runtime is the only slow part of an export, and
    // it is cached on disk after the first time a platform is built.
    const runtime = query.runtime === 'bundled' ? 'bundled' : 'portable';
    const target = query.platform || process.platform;
    const electron = runtime === 'bundled' ? await resolveDist({ target, root }) : null;
    // Payload files are named, not read: the archive streams them from disk as it is written.
    return createPortableBuild({ project, assetSource: path => store.referencedSource(path),
      version: readEngineVersion(versionFile), platform: target, runtime,
      ...(electron ? { electronDist: electron.directory, electronVersion: electron.version } : {}) });
  };
  // The archive is written straight into the response, so neither the service nor the page ever
  // holds a whole game: a build is as large as its assets and the runtime it carries.
  const sendBuild = async (built, res) => {
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${built.filename}"` });
    try {
      await built.write(res);
      res.end();
    } catch (error) {
      if (!res.headersSent) throw error;
      console.error(`Export of ${built.filename} stopped: ${error.message}`);
      res.destroy(error);
    }
  };
  const exportBuild = async (req, res) => {
    const project = req.method === 'POST' ? validateProject(req.body?.project) : store.snapshot().project;
    await sendBuild(await exportBuildFor(project, req.query), res);
  };
  app.route('/api/export/build').get(exportBuild).post(exportBuild);
  // The editor prepares a build, then lets the browser download it from a one-time URL: the
  // download manager writes it to disk as it arrives, where `fetch().blob()` would hold the whole
  // archive in the page. The ticket is a 256-bit secret, which is why that URL needs no header.
  const exportTickets = new Map();
  app.post('/api/export/build/prepare', async (req, res) => {
    const built = await exportBuildFor(validateProject(req.body?.project), req.query);
    const now = Date.now();
    for (const [key, ticket] of exportTickets) if (ticket.expires < now) exportTickets.delete(key);
    while (exportTickets.size >= 2) exportTickets.delete(exportTickets.keys().next().value);
    const ticket = randomBytes(32).toString('hex');
    exportTickets.set(ticket, { built, expires: now + 10 * 60 * 1000 });
    res.json({ url: `/api/export/download/${ticket}`, filename: built.filename,
      files: built.manifest.fileCount, bytes: built.manifest.totalBytes });
  });
  app.get('/api/export/download/:ticket', async (req, res) => {
    const ticket = exportTickets.get(req.params.ticket);
    exportTickets.delete(req.params.ticket);
    if (!ticket || ticket.expires < Date.now()) return res.status(404).json({ error: 'This export link has expired. Export the game again.' });
    await sendBuild(ticket.built, res);
  });
  // Playtest logs: the browser posts batches of failures during play and the
  // service appends them to a file, so nothing is lost when the tab closes.
  let logBudget = { minute: Math.floor(Date.now() / 60000), used: 0 };
  const withinLogBudget = count => {
    const minute = Math.floor(Date.now() / 60000);
    if (minute !== logBudget.minute) logBudget = { minute, used: 0 };
    logBudget.used += count;
    return logBudget.used <= LOG_LIMITS.requestsPerMinute;
  };
  app.post('/api/playtest/logs', (req, res) => {
    const session = req.body?.session;
    if (!isLogId(session)) return res.status(400).json({ error: 'Playtest session id is invalid' });
    if (!Array.isArray(req.body?.entries)) return res.status(400).json({ error: 'Playtest log entries must be an array' });
    if (req.body.entries.length > LOG_LIMITS.entriesPerRequest) {
      return res.status(413).json({ error: `At most ${LOG_LIMITS.entriesPerRequest} playtest log entries per request` });
    }
    if (!withinLogBudget(req.body.entries.length)) {
      return res.status(429).json({ error: 'Too many playtest log entries in one minute' });
    }
    const entries = req.body.entries.map(entry => normalizeLogEntry(entry, { session }));
    const header = req.body.header && typeof req.body.header === 'object' ? normalizeLogEntry(req.body.header, { session }) : undefined;
    res.json(playtestLogs.append(session, entries, { header }));
  });
  app.get('/api/playtest/logs', (req, res) => res.json(playtestLogs.list()));
  app.get('/api/playtest/logs/:session', (req, res) => {
    if (!isLogId(req.params.session)) return res.status(400).json({ error: 'Playtest session id is invalid' });
    res.json(playtestLogs.read(req.params.session));
  });
  app.delete('/api/playtest/logs', (req, res) => res.json(playtestLogs.clear()));
  // Placeholder records: the same session-log format, written to their own folder so a
  // playtest's real failures are not buried under thousands of grey boxes.
  app.post('/api/placeholder/logs', (req, res) => {
    const session = req.body?.session;
    if (!isLogId(session)) return res.status(400).json({ error: 'Placeholder session id is invalid' });
    if (!Array.isArray(req.body?.entries)) return res.status(400).json({ error: 'Placeholder log entries must be an array' });
    if (req.body.entries.length > LOG_LIMITS.entriesPerRequest) {
      return res.status(413).json({ error: `At most ${LOG_LIMITS.entriesPerRequest} placeholder entries per request` });
    }
    if (!withinLogBudget(req.body.entries.length)) return res.status(429).json({ error: 'Too many placeholder entries in one minute' });
    const entries = req.body.entries.map(entry => normalizeLogEntry({ severity: 'info', ...entry }, { session }));
    const header = req.body.header && typeof req.body.header === 'object' ? normalizeLogEntry(req.body.header, { session }) : undefined;
    res.json(placeholderLogs.append(session, entries, { header }));
  });
  app.get('/api/placeholder/logs', (req, res) => res.json(placeholderLogs.list()));
  app.get('/api/placeholder/logs/:session', (req, res) => {
    if (!isLogId(req.params.session)) return res.status(400).json({ error: 'Placeholder session id is invalid' });
    res.json(placeholderLogs.read(req.params.session));
  });
  app.delete('/api/placeholder/logs', (req, res) => res.json(placeholderLogs.clear()));
  // Addons. The project is the store, so nothing is written beside it: a URL is read into a manifest
  // and its files, and the editor installs them with the normal validated edit.
  app.post('/api/addons/fetch', async (req, res, next) => {
    try { res.json(await fetchAddon(String(req.body?.url ?? ''), { fetchImpl })); }
    catch (error) { next(error); }
  });
  app.get('/api/addons', (req, res) => res.json({ addons: projectAddons(store.snapshot().project)
    .map(addon => ({ id: addon.id, name: addon.name, version: addon.version, enabled: addon.enabled !== false })) }));
  // An addon's own files, served from the project: a script has to come from this origin to run under
  // the studio's CSP, and it has to come from the project so the project stays self-contained.
  // The project is the store, and the editor holds the project — a freshly installed addon is in the
  // page before it is in the saved file. Its scripts have to load *now*, so the page stages the files
  // it is about to import here first; the route prefers the project, so a saved addon needs no stage.
  // A staged copy exists only to bridge the moment between "installed in this page" and "saved into the
  // project". Nothing deletes it, so it expires: a studio left open overnight must not hold every addon
  // anyone ever installed.
  const STAGED_ADDON_MS = 10 * 60 * 1000;
  const stagedAddons = new Map();
  const pruneStagedAddons = () => {
    const cutoff = Date.now() - STAGED_ADDON_MS;
    for (const [id, entry] of stagedAddons) if (entry.at < cutoff) stagedAddons.delete(id);
  };
  app.post('/api/addons/stage', (req, res) => {
    pruneStagedAddons();
    const id = String(req.body?.id ?? '');
    const files = req.body?.files;
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) return res.status(400).json({ error: 'Invalid addon id' });
    if (!files || typeof files !== 'object' || Array.isArray(files)) return res.status(400).json({ error: 'An addon stage needs files' });
    const names = Object.keys(files);
    if (names.length > 64) return res.status(400).json({ error: 'An addon may stage at most 64 files' });
    let total = 0;
    for (const name of names) {
      const body = files[name];
      if (typeof body !== 'string' || name.includes('..') || name.startsWith('/')) return res.status(400).json({ error: `Addon file ${name} is not usable` });
      total += body.length;
    }
    if (total > 4 * 1024 * 1024) return res.status(413).json({ error: 'An addon may stage at most 4 MiB of files' });
    if (stagedAddons.size >= 32 && !stagedAddons.has(id)) return res.status(400).json({ error: 'Too many staged addons' });
    stagedAddons.set(id, { files: { ...files }, at: Date.now() });
    res.json({ staged: id, files: names.length });
  });
  app.get('/api/addons/:id/*name', (req, res) => {
    pruneStagedAddons();
    // Express 5 hands a `*name` wildcard back as an array of path segments, so `String()` on it
    // joined them with commas: `lib/util.js` became `lib,util.js`, a key no addon has, and every
    // addon with a file in a folder answered 404 while the staging route accepted it.
    const name = [].concat(req.params.name ?? []).join('/');
    const body = addonFile(store.snapshot().project, req.params.id, name) ?? stagedAddons.get(String(req.params.id))?.files?.[name] ?? null;
    if (body === null) return res.status(404).json({ error: 'That addon file is not in this project' });
    const extension = name.toLowerCase().split('.').pop();
    const type = { js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', json: 'application/json',
      css: 'text/css', md: 'text/plain', txt: 'text/plain', glsl: 'text/plain', wgsl: 'text/plain',
      frag: 'text/plain', vert: 'text/plain', tsl: 'text/plain', html: 'text/plain', svg: 'image/svg+xml' }[extension];
    if (!type) return res.status(415).json({ error: 'That addon file is not a kind the studio serves' });
    res.type(type).send(body);
  });
  // The document, with each stored payload left as the file it is: a project holding three large
  // models is 490 MB of base64, which `JSON.stringify` refuses outright ("Invalid string length").
  app.get('/api/project', (req, res) => res.json(store.clientDocument()));
  // One stored payload, streamed from the project folder. `?file=` is the name the document carries.
  app.get('/api/project/asset', (req, res, next) => {
    try {
      // Streamed from disk: reading a 200 MB model into one Buffer to answer a fetch cost the server
      // that much memory again, for every model the editor opened.
      const { path, size, mime } = store.assetPayloadFile(String(req.query.file || ''));
      res.set({ 'Content-Type': mime, 'Content-Length': String(size), 'Cache-Control': 'no-store' });
      const stream = createReadStream(path);
      stream.on('error', next);
      stream.pipe(res);
    } catch (error) { next(error); }
  });
  app.put('/api/project', (req, res) => {
    if (!req.body || !Object.hasOwn(req.body, 'projectId')) return res.status(400).json({ error: 'Save request is missing project identity. Refresh the editor before saving.' });
    // `replaceStale` is the editor's answer to a 409: its own edits win, and the server
    // keeps the copy they replace beside the project rather than dropping it.
    res.json(store.update(req.body.project, req.body.revision, req.body.projectId,
      { replaceStale: req.body.replaceStale === true }));
  });
  // One asset payload, streamed rather than parsed: a model is hundreds of megabytes, and posting
  // it inside the save's JSON is what made the request too large to send at all. The answer is the
  // file the document names in place of its bytes.
  app.post('/api/project/assets', async (req, res, next) => {
    try {
      if (String(req.headers['content-type'] || '').split(';')[0] !== 'application/octet-stream') {
        return res.status(415).json({ error: 'Send an asset payload as bytes (application/octet-stream)' });
      }
      res.json(await store.storeAssetPayload({
        name: String(req.query.name || ''),
        mime: String(req.query.mime || ''),
        stream: req,
        limit: LIMITS.assetPayloadBytes,
      }));
    } catch (error) { next(error); }
  });
  // Stored projects: the studio reopens the active one on the next start, so switching
  // and adopting both have to be reachable from the client.
  app.get('/api/projects', (req, res) => res.json(store.list()));
  app.post('/api/projects/open', (req, res) => {
    store.open(String(req.body?.id ?? ''), { snapshot: false });
    res.json(store.clientDocument());
  });
  app.post('/api/project/adopt', (req, res) => res.json(store.adopt(req.body?.project, req.body?.title,
    { temporary: req.body?.temporary === true })));
  // Export is the same folder the studio saves: the document plus the asset files it names, so a
  // model, a texture and a sound leave as themselves rather than as base64 in one JSON blob.
  const exportProject = (req, res) => {
    const snapshot = req.method === 'POST'
      ? { project: validateProject(req.body?.project), revision: 0 } : store.snapshot();
    const entries = projectZipEntries(snapshot.project, { revision: snapshot.revision,
      read: path => store.readAssetFile(path) });
    const bytes = createZipArchive(entries, new Date());
    const slug = projectSlug(snapshot.project.title || 'project');
    res.set({ 'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${slug}.opendle.zip"`,
      'Content-Length': String(bytes.length),
      'X-Opendle-Assets': String(entries.length - 1) }).send(bytes);
  };
  app.route('/api/export/project').get(exportProject).post(exportProject);
  // Opening an exported folder: the client posts the zip's bytes and gets the project back with
  // its assets inlined, which is the document the editor works with.
  app.post('/api/project/unpack', express.raw({ type: 'application/octet-stream', limit: archiveLimit }), async (req, res, next) => {
    try {
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send the project archive as bytes' });
      const unpacked = await readProjectArchive(req.body);
      res.json(unpacked);
    } catch (error) { next(error); }
  });
  let aiBusy = false;
  app.post('/api/ai', async (req, res) => {
    if (aiBusy) return res.status(429).json({ error: 'An AI request is already running' });
    if (typeof req.body.prompt !== 'string' || !req.body.prompt.trim() || req.body.prompt.length > 8000) {
      return res.status(400).json({ error: 'Prompt must be 1-8000 characters' });
    }
    const snapshot = store.snapshot();
    if (req.body.revision !== snapshot.revision) return res.status(409).json({ error: 'Save your project before requesting AI changes' });
    aiBusy = true;
    try {
      const result = await proposeChanges({ project: snapshot.project, prompt: req.body.prompt, apiKey: aiSettings.key(), model: aiSettings.model(), fetchImpl });
      res.json({ ...result, revision: snapshot.revision });
    } finally {
      aiBusy = false;
    }
  });
  // The Agent window: a chat that keeps its own transcript, so the conversation can be destroyed
  // when the window closes instead of lingering in the server's memory.
  const agentSessions = new Map();
  const AGENT_SESSIONS = 4;
  // A closed window deletes its conversation, but a browser tab can also die without saying so.
  // Pruning and, at the limit, giving up the oldest idle conversation keeps a forgotten window from
  // using up the studio's chat slots for ever.
  const AGENT_SESSION_TTL = 6 * 60 * 60 * 1000;
  const pruneAgentSessions = () => {
    const now = Date.now();
    for (const [id, session] of agentSessions) {
      if (!session.busy && now - session.lastUsed > AGENT_SESSION_TTL) agentSessions.delete(id);
    }
  };
  const agentInfo = req => {
    const settings = aiSettings.view();
    return {
      configured: settings.configured, model: settings.model, settings,
      // The same endpoint a Copilot/VS Code MCP host points at; the token is the one this page
      // already uses for every request, so nothing new is exposed by copying it.
      mcp: { url: `${req.protocol}://${req.get('host')}/mcp`, token },
      tools: toolDefinitions.map(tool => tool.name),
    };
  };
  // The small settings panel behind the Agent window's gear: the key and model, without a restart.
  app.get('/api/ai/settings', (req, res) => {
    res.set('Cache-Control', 'no-store').json(aiSettings.view());
  });
  app.put('/api/ai/settings', (req, res) => {
    try {
      res.json(aiSettings.update(req.body || {}));
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });
  app.post('/api/ai/settings/test', async (req, res) => {
    try {
      res.json(await aiSettings.test({ apiKey: req.body?.apiKey, model: req.body?.model, fetchImpl }));
    } catch (error) {
      res.status(error.status || 502).json({ error: error.message });
    }
  });
  app.post('/api/agent', (req, res) => {
    pruneAgentSessions();
    if (agentSessions.size >= AGENT_SESSIONS) {
      const idle = [...agentSessions].filter(([, session]) => !session.busy).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (!idle) return res.status(429).json({ error: `${AGENT_SESSIONS} Agent conversations are open and all are working; close one` });
      agentSessions.delete(idle[0]);
    }
    const id = randomBytes(16).toString('hex');
    agentSessions.set(id, { history: [], busy: false, createdAt: Date.now(), lastUsed: Date.now() });
    res.set('Cache-Control', 'no-store').json({ sessionId: id, ...agentInfo(req) });
  });
  app.delete('/api/agent/:id', (req, res) => {
    const existed = agentSessions.delete(req.params.id);
    res.json({ closed: existed });
  });
  app.post('/api/agent/:id', async (req, res) => {
    const session = agentSessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'This Agent conversation was closed' });
    if (session.busy) return res.status(429).json({ error: 'The Agent is still answering the previous message' });
    const snapshot = store.snapshot();
    // A chat works on the document in front of the author, unsaved edits included, so a project
    // small enough to send is used as it stands. A campaign too large to send falls back to the
    // saved project, and then the save has to be current: the reply describes a document the
    // author is not looking at otherwise.
    let project = snapshot.project;
    if (req.body?.project !== undefined) {
      try { validateProject(req.body.project); }
      catch (error) { return res.status(400).json({ error: `The project sent with the message is not valid: ${error.message}` }); }
      project = req.body.project;
    } else if (req.body?.revision !== undefined && req.body.revision !== snapshot.revision) {
      return res.status(409).json({ error: 'Save your project before asking the Agent to change it' });
    }
    session.busy = true;
    session.lastUsed = Date.now();
    const detached = new AbortController();
    const stopWhenGone = () => { if (!res.writableEnded) detached.abort(); };
    res.on('close', stopWhenGone);
    try {
      const result = await runAgentTurn({
        history: session.history, project,
        prompt: req.body?.prompt, apiKey: aiSettings.key(), model: aiSettings.model(),
        fetchImpl, signal: detached.signal,
      });
      session.history.push({ role: 'user', content: String(req.body.prompt) },
        { role: 'assistant', content: result.reply });
      res.json({ ...result, revision: snapshot.revision });
    } catch (error) {
      // A closed window has nobody to answer; anything else is reported to the chat.
      if (!res.destroyed) res.status(error.status >= 400 && error.status < 600 ? error.status : 502).json({ error: error.message });
    } finally {
      res.off('close', stopWhenGone);
      session.busy = false;
    }
  });
  app.post('/mcp', async (req, res) => {
    const server = new McpServer({ name: 'OpenDLE', version: readEngineVersion(versionFile) });
    for (const tool of toolDefinitions) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.shape }, async args => {
        try {
          const snapshot = store.snapshot();
          const result = applyTool(snapshot.project, tool.name, args, { playtestLogs });
          if (result.changed) store.update(result.project, snapshot.revision);
          // An answer is the report, never the document: a write used to hand the whole project
          // back, which for an imported campaign is megabytes re-sent to the model on every
          // further round of the conversation. `project_get` is the one tool that reads it.
          const answer = result.report ?? { ok: true, changed: result.changed };
          return { content: [{ type: 'text', text: compactToolText(answer, { compact: tool.name !== 'payload_get' }) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error.message }] };
        }
      });
    }
    server.registerResource('project', 'opendle://project', { description: 'Active OpenDLE project', mimeType: 'application/json' },
      async uri => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(store.snapshot()) }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use stateless Streamable HTTP POST' }));
  app.use('/api', (req, res) => res.status(404).json({ error: `Unknown API endpoint: ${req.method} ${req.originalUrl}. Check that the editor and running OpenDLE backend are up to date.` }));
  // App code must revalidate on every load: a browser holding an old module makes the
  // editor show stale geometry with no visible sign that it is out of date.
  const revalidate = (res) => res.set('Cache-Control', 'no-cache');
  app.use('/virtual-mesh-cache', express.static(virtualMeshBake.cacheRoot, {
    setHeaders: res => res.set('Cache-Control', 'public, max-age=31536000, immutable'),
  }));
  let virtualMeshBuild;
  const virtualMeshStatic = express.static(resolve(root, 'public/vendor/virtual-mesh'), { setHeaders: revalidate });
  app.use('/vendor/virtual-mesh', async (req, res, next) => {
    virtualMeshBuild ||= buildVirtualMeshRuntime();
    try {
      await virtualMeshBuild;
      virtualMeshStatic(req, res, next);
    } catch (error) {
      virtualMeshBuild = null;
      next(error);
    }
  });
  app.use('/shared', express.static(resolve(root, 'shared'), { setHeaders: revalidate }));
  // A shader folder is readable as it sits on disk, so a shader can also be fetched by path.
  app.use('/shaders', express.static(resolve(root, 'shaders'), { setHeaders: revalidate }));
  app.use('/scriptlets', express.static(scriptletsDir, { setHeaders: revalidate }));
  app.use('/vendor/three', express.static(resolve(root, 'node_modules/three/build')));
  app.get('/vendor/rapier/rapier.mjs', (req, res) => res.sendFile(resolve(root, 'node_modules/@dimforge/rapier3d-compat/rapier.mjs')));
  // Every addon is rewritten, not a hand-picked four: an addon imported by a dependency (the
  // terrain runtime pulls `controls/OrbitControls.js`) would otherwise reach the bare `three`
  // specifier, which the import map points at the WebGPU build — and that build has no
  // `WebGLRenderer` at all. The classic module build is the one both the editor and the addons use.
  const addonRoot = resolve(root, 'node_modules/three/examples/jsm');
  app.get(/^\/vendor\/three-addons\/(.+)$/, (req, res, next) => {
    const module = req.params[0];
    const file = resolve(addonRoot, module);
    if (!file.startsWith(addonRoot) || !file.endsWith('.js')) return next();
    try {
      res.type('application/javascript').send(
        readFileSync(file, 'utf8').replaceAll("from 'three'", "from '/vendor/three/three.module.js'"));
    } catch { next(); }
  });
  app.use('/vendor/three-addons', express.static(addonRoot));
  // Procedural Terrains, served as the package ships it: its ESM entry points, its workers and the
  // declarations are all under `dist/`. `fflate` is its only dependency, and it is a browser ESM
  // build of its own.
  app.use('/vendor/terrain', express.static(resolve(root, 'node_modules/procedural-terrains/dist')));
  app.use('/vendor/fflate', express.static(resolve(root, 'node_modules/fflate/esm')));
  app.use(express.static(resolve(root, 'public'), { setHeaders: revalidate }));
  app.use((error, req, res, next) => {
    console.error(`${req.method} ${req.path}: ${error.message}`);
    if (res.headersSent) return next(error);
    const status = error.status || 400;
    // A conflict says which one it is, so the editor can tell a stale save (which it may
    // resolve itself) from a save aimed at a project another window opened (which it may not).
    res.status(status).json({ error: status === 413 ? 'Request is too large' : error.message,
      ...(error.code ? { code: error.code } : {}), ...(error.revision !== undefined ? { revision: error.revision } : {}) });
  });
  return { app, token, store };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535');
  const { app, token } = createApp({ token: process.env.OPENDLE_TOKEN || undefined });
  // A first start, a fresh clone, or a checkout newer than the last build: one build is a fraction
  // of a second, and a stale site is worse than a slow start.
  try {
    if (docsAreStale({ out: docsDirectory, base: root })) buildDocs({ out: docsDirectory, base: root, quiet: true });
  } catch (error) { console.warn(`Engine docs were not built: ${error.message}`); }
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`OpenDLE: http://127.0.0.1:${port}`);
    console.log(`MCP endpoint: http://127.0.0.1:${port}/mcp`);
    console.log(`Local MCP bearer token: ${token}`);
  });
  server.on('error', error => { console.error(`OpenDLE could not start: ${error.message}`); process.exitCode = 1; });
}
