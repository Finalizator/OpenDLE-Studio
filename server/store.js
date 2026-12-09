import { createHash } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSET_DIRECTORY, PROJECT_FILE, assetDataUrl, assetFileName, assetMime, documentBytes, isFolderDocument,
  folderFileExists, folderFilePath, packProject, readFolderFile, unpackProject } from './project-folder.js';
import { migrateModelFacing } from '../shared/entity-visuals.js';
import { migrateEnemySpriteRules } from '../shared/sprite-animation.js';
import { migratePropDeathStates } from '../shared/actors.js';
import { migrateGeneratedEnemyRules } from '../shared/enemy-script.js';
import { createProject, validateProject } from '../shared/project.js';
import { installEngineScripts } from '../shared/engine-script.js';
import { upgradePickupReach } from '../shared/doom-hud.js';
import { refreshShippedShaders } from '../shared/shaders.js';
import { setShaderLibrary } from '../shared/shader-library.js';
import { readShaderLibrary } from './shader-library.js';
import { syncRampModels } from '../shared/ramp-model.js';
import { payloadByFile } from '../shared/model-payload.js';

// The shaders the engine ships are folders under `shaders/`, so the store reads them once at
// start-up: everything that creates or refreshes a shipped effect works from that library.
const shaderLibrary = readShaderLibrary(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'shaders'));
setShaderLibrary(shaderLibrary.shaders);
for (const problem of shaderLibrary.problems) console.warn(`Shader library: shaders/${problem.folder}: ${problem.error}`);

function prepareProceduralRamps(project) {
  validateProject(project);
  if (!(project.map?.entities || []).some(entity => entity.type === 'ramp' && entity.ramp)) return project;
  const copy = structuredClone(project);
  syncRampModels(copy);
  validateProject(copy);
  return copy;
}

/** The list of stored projects and which one the studio reopens on the next start. */
const INDEX_NAME = 'projects.json';
/**
 * Where a payload waits when it is uploaded before the project that names it exists.
 *
 * Importing a game is a first save, and a 206 MB model has to reach the server before its document
 * does. A payload written into the *open* project's `assets/` would be collected by that project's
 * next save, because nothing in its document names it; this folder belongs to no project and is
 * cleared at start-up, when no document in memory can still name what is in it.
 */
const UPLOAD_DIRECTORY = 'uploads';
/**
 * A save that lands over a copy another client saved keeps that copy beside the project,
 * as `superseded-rev<revision>.json` plus a `.files` manifest naming the asset and section
 * files it needs. The newest few are kept: a pair of windows fighting over one project must
 * not fill the disk, and the manifests are what stop a later save from collecting files an
 * older copy still names.
 */
const SUPERSEDED_KEPT = 3;
/** The one slot an import is stored in until the user saves it. */
export const TEMPORARY_ID = 'temporary';

/** A file safe id for a project title: lowercase, dashes, no path characters. */
export function projectSlug(title) {
  const slug = String(title ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return slug || 'project';
}

/** Files the superseded copies in a project folder still need, read from their manifests. */
function supersededFiles(directory) {
  const paths = new Set();
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.files') || !name.startsWith('superseded-rev')) continue;
    try {
      for (const path of JSON.parse(readFileSync(join(directory, name), 'utf8'))) paths.add(String(path));
    } catch (error) {
      // A manifest that cannot be read protects nothing; the project itself is unaffected.
      console.error(`OpenDLE studio: unreadable superseded manifest ${name}: ${error.message}`);
    }
  }
  return paths;
}

/** Retires the oldest superseded copies, so conflict saves cannot pile up forever. */
function pruneSuperseded(directory, keep = SUPERSEDED_KEPT - 1) {
  const revisions = readdirSync(directory)
    .map(name => /^superseded-rev(\d+)\.json$/.exec(name))
    .filter(Boolean)
    .map(match => Number(match[1]))
    .sort((left, right) => right - left);
  for (const revision of revisions.slice(keep)) {
    rmSync(join(directory, `superseded-rev${revision}.json`), { force: true });
    rmSync(join(directory, `superseded-rev${revision}.files`), { force: true });
  }
}

function unusedProjectId(title, index) {
  const base = projectSlug(title);
  let id = base, suffix = 2;
  while (id === TEMPORARY_ID || index.projects.some(entry => entry.id === id)) id = `${base.slice(0, 50)}-${suffix++}`;
  return id;
}

/**
 * Reads a saved project, in any of the formats this studio has written.
 *
 * - the first format was the bare project;
 * - the second put `{ project, revision }` in one file, assets inlined as data URLs;
 * - the current one is a folder: the same document, with each asset's bytes in a file beside it.
 *
 * The first two still open, so an installation that predates the folder is not stranded.
 */
function readSaved(file) {
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  // Version 1 files are a bare project from the first saved format.
  if (saved.version === 1) return { project: migrateGeneratedEnemyRules(migratePropDeathStates(migrateEnemySpriteRules(migrateModelFacing(saved)))), revision: 0 };
  if (isFolderDocument(saved)) {
    const directory = dirname(file);
    // Models stay the files they are (see `shared/model-payload.js`): the client fetches the ones the
    // open level draws, and the server never holds a base64 copy of a 200 MB model it does not use.
    const unpacked = unpackProject(saved, path => readFolderFile(directory, path),
      { reference: path => folderFileExists(directory, path) });
    return { ...unpacked, project: migrateGeneratedEnemyRules(migratePropDeathStates(migrateEnemySpriteRules(migrateModelFacing(unpacked.project)))) };
  }
  if (!Number.isSafeInteger(saved.revision) || saved.revision < 0) throw new Error('Saved project revision is invalid');
  return { project: migrateGeneratedEnemyRules(migratePropDeathStates(migrateEnemySpriteRules(migrateModelFacing(saved.project)))), revision: saved.revision };
}

/**
 * Projects stored beside the studio, and the one that was open last.
 *
 * The studio used to have a single project file, so every start reopened whatever was
 * saved there no matter what the user had been working on. The store now keeps a list
 * (`projects.json` next to the project files) with the active id, writes every project
 * to its own file and reopens the active one; an installation that still has the old
 * single file adopts it as the first entry instead of losing it.
 */
export class ProjectStore {
  constructor(file, { directory = file ? dirname(resolve(file)) : null } = {}) {
    this.file = file ? resolve(file) : null;
    this.directory = directory ? resolve(directory) : null;
    this.revision = 0;
    this.project = installEngineScripts(createProject(), { organizeStarter: true });
    this.index = { version: 1, active: null, projects: [] };
    // A store without a folder (the in-process fixtures, a preview) keeps its projects
    // in memory so opening and switching behave the same way.
    this.documents = new Map();
    if (this.directory) this.load();
    if (this.directory) this.migrateStoredProjects();
    if (this.directory) {
      try { rmSync(join(this.directory, UPLOAD_DIRECTORY), { recursive: true, force: true }); }
      catch (error) { console.warn(`OpenDLE studio: the upload cache could not be cleared: ${error.message}`); }
    }
    // Older imports reach only 36 units and 56 up, which cannot take an item from a
    // ledge; this is idempotent and the next save keeps it.
    upgradePickupReach(this.project);
    // The water effect ships with the engine but lives in the project, so a level made before it
    // was fixed would keep its old shading forever. Opened files are brought up to this build.
    // A project with no shipped effects is untouched.
    refreshShippedShaders(this.project);
    validateProject(this.project);
  }

  indexPath() {
    return this.directory ? join(this.directory, INDEX_NAME) : null;
  }

  /** Resolves an entry's file and refuses anything outside the project folder. */
  fileFor(entry) {
    if (!this.directory) throw new Error('This store has no project folder');
    const file = resolve(this.directory, entry.file);
    if (relative(this.directory, file).startsWith('..')) throw new Error(`Project ${entry.id} points outside the project folder`);
    return file;
  }

  activeEntry() {
    return this.index.projects.find(entry => entry.id === this.index.active) ?? null;
  }

  load() {
    const indexFile = this.indexPath();
    if (indexFile && existsSync(indexFile)) {
      let saved;
      try { saved = JSON.parse(readFileSync(indexFile, 'utf8')); }
      catch (error) { throw new Error(`The project list could not be read (${error.message})`); }
      if (saved?.version !== 1 || !Array.isArray(saved.projects) ||
        !(saved.active === null || typeof saved.active === 'string') ||
        saved.projects.some(entry => typeof entry?.id !== 'string' || !entry.id || typeof entry.file !== 'string' || !entry.file) ||
        new Set(saved.projects.map(entry => entry.id)).size !== saved.projects.length) {
        throw new Error('The project list is invalid. Keep projects.json and the project folders intact for recovery.');
      }
      this.index = {
        version: 1,
        active: saved.active,
        projects: saved.projects,
        ...(Number.isSafeInteger(saved.temporaryRevision) ? { temporaryRevision: saved.temporaryRevision } : {}),
      };
    }
    // A studio that predates the project list keeps its single project file.
    if (!this.index.active && !this.index.projects.length && this.file && existsSync(this.file)) {
      const { project, revision } = readSaved(this.file);
      const entry = { id: projectSlug(project.title), title: project.title || 'Project',
        file: relative(this.directory, this.file), updatedAt: new Date().toISOString() };
      // Written back with the next save, so opening a read-only installation (an
      // exported game, a bundle opened for inspection) still works.
      this.index = { version: 1, active: entry.id, projects: [entry] };
      this.project = project;
      this.revision = revision;
      return;
    }
    const active = this.activeEntry();
    if (!active) {
      if (this.index.active) throw new Error(`The active project is missing from the project list: ${this.index.active}`);
      return;
    }
    const file = this.fileFor(active);
    if (!existsSync(file)) {
      // The active project's folder is gone (cleaned up, or a copy that failed halfway). That
      // costs that one project, not the editor: fall back to whichever project is still on disk
      // and let the next save write the index again.
      const survivor = (this.index.projects || []).find(item => item && item.id !== active.id && existsSync(this.fileFor(item)));
      if (!survivor) throw new Error(`Project file is missing: ${active.file}`);
      const { project, revision } = readSaved(this.fileFor(survivor));
      this.index = { version: 1, active: survivor.id, projects: this.index.projects };
      this.project = project;
      this.revision = revision;
      return;
    }
    const { project, revision } = readSaved(file);
    this.project = project;
    this.revision = revision;
  }

  saveIndex(index = this.index) {
    const indexFile = this.indexPath();
    if (!indexFile) return;
    mkdirSync(this.directory, { recursive: true });
    writeFileSync(`${indexFile}.tmp`, JSON.stringify(index, null, 2), { mode: 0o600 });
    renameSync(`${indexFile}.tmp`, indexFile);
  }

  /**
   * Writes a project as a folder: the document, and one file per asset payload.
   *
   * An asset file is named after its content, so a save only writes the payloads it has not
   * written before and two assets with the same bytes share one file. Files this save no longer
   * names are removed, which is what keeps a folder from growing every time a texture is replaced.
   */
  writeProject(entry, project, revision, keep = null) {
    if (!this.directory) return { rollback() {}, cleanup() {} };
    const previous = this.fileFor(entry);
    // Everything new is written into a folder of its own, including a project that used to be
    // one big JSON file: the next save moves it rather than writing that format again.
    entry.file = join('projects', entry.id, PROJECT_FILE);
    const file = this.fileFor(entry), directory = dirname(file);
    const assets = join(directory, ASSET_DIRECTORY);
    mkdirSync(assets, { recursive: true });
    const oldDocument = existsSync(file) ? readFileSync(file) : null;
    const { document, files, referenced } = packProject(project, { revision, immutableSections: true });
    const written = new Set();
    // A model the document names by file is already on disk: in this folder for an ordinary save, or
    // in the folder of the project open until now when this save adopts or promotes it under a new id.
    for (const path of referenced) {
      written.add(path);
      const target = folderFilePath(directory, path);
      if (!target) throw new Error(`Asset path ${path} leaves the project folder`);
      if (existsSync(target)) continue;
      const source = this.referencedSource(path);
      if (!source) throw new Error(`${path} is not in the project folder or the upload cache. Import the model again.`);
      mkdirSync(dirname(target), { recursive: true });
      // A hard link costs no space and no time for a 200 MB model; a copy across file systems does.
      try { linkSync(source, target); } catch { copyFileSync(source, target); }
    }
    for (const payload of files) {
      written.add(payload.path);
      const target = join(directory, payload.path);
      // Hashed sections leave the old document's campaign and actors untouched until commit.
      // Existence is not enough, and neither is the size: the name is the content hash, so a payload
      // damaged outside the studio (an interrupted copy of the data folder, a sync tool, a
      // quarantine stub) keeps the name the document asks for, and every later save skipped it — the
      // damaged file was permanent, and the next launch drew it. A same-size payload is compared
      // byte for byte, so a save always writes what the document holds.
      if (existsSync(target) && statSync(target).size === payload.bytes.length &&
        readFileSync(target).equals(Buffer.from(payload.bytes))) continue;
      writeFileSync(`${target}.tmp`, payload.bytes, { mode: 0o600 });
      renameSync(`${target}.tmp`, target);
    }
    writeFileSync(`${file}.tmp`, documentBytes(document), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    return {
      saved: { file: entry.file, assets: files.length },
      // The file each payload ended up in, in the order the document names its assets.
      assetFiles: (document.project.assets || []).map(asset => asset.file ?? null),
      rollback() {
        if (oldDocument) {
          writeFileSync(`${file}.tmp`, oldDocument, { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
        } else rmSync(file, { force: true });
      },
      cleanup() {
        // `keep` is the copy this save just replaced; the manifests cover the ones replaced
        // before it, so an older backup is never left pointing at files removed since.
        const kept = supersededFiles(directory);
        const retained = path => written.has(path) || Boolean(keep?.has(path)) || kept.has(path);
        for (const name of readdirSync(assets)) {
          if (!retained(`${ASSET_DIRECTORY}/${name}`)) rmSync(join(assets, name), { force: true });
        }
        for (const name of readdirSync(directory)) {
          if (/^(actors|game)(-[a-f0-9]{64})?\.json$/.test(name) && !retained(name)) rmSync(join(directory, name));
        }
        // Keep a portable game's seed; only retire the old studio single-file format.
        if (previous !== file && basename(previous) === `${entry.id}.json`) rmSync(previous, { force: true });
      },
    };
  }

  /** Publish memory only after both disk writes succeed; failed index writes restore the document. */
  persist(entry, project, revision, index, temporary = null, superseded = null) {
    const next = structuredClone(project);
    const transaction = this.writeProject(entry, next, revision, superseded?.keep);
    // The stored document names one file per payload, and the copy this process keeps says the same,
    // so a save and a reopen answer with the same document.
    if (transaction.assetFiles) {
      for (const [index, asset] of (next.assets || []).entries()) {
        const file = transaction.assetFiles[index];
        if (file) asset.file = file; else delete asset.file;
        // Its bytes are on disk now; keeping them in memory as base64 cost 1.33 bytes per byte of
        // every model in the project for as long as it was open.
        if (file && payloadByFile(asset)) delete asset.src;
      }
    }
    try { this.saveIndex(index); }
    catch (error) {
      try { transaction.rollback(); }
      catch (rollbackError) {
        throw new AggregateError([error, rollbackError],
          `Save failed (${error.message}) and the previous document could not be restored (${rollbackError.message}). Keep the editor open and export your edits.`);
      }
      throw error;
    }
    this.index = index;
    this.project = next;
    this.revision = revision;
    if (!this.directory) this.documents.set(entry.id, { project: structuredClone(next), revision });
    let warning;
    try {
      transaction.cleanup();
      if (temporary) {
        if (this.directory) {
          const file = this.fileFor(temporary);
          // A replaced copy written in the slot's own folder keeps that folder: it is a
          // complete project, and removing it would take the copy's assets with it.
          const keeps = superseded && dirname(superseded.file) === dirname(file);
          if (!keeps) {
            if (file === join(this.directory, 'projects', TEMPORARY_ID, PROJECT_FILE)) {
              rmSync(dirname(file), { recursive: true, force: true });
            } else rmSync(file, { force: true });
          }
        }
        this.documents.delete(temporary.id);
      }
    } catch (error) {
      warning = `Project saved, but old files could not be cleaned up: ${error.message}`;
      console.error(warning);
    }
    return { ...this.snapshot(), saved: transaction.saved, ...(superseded ? { superseded: { file: superseded.file } } : {}),
      ...(warning ? { warning } : {}) };
  }

  entryRevision(entry) {
    if (!entry) return 0;
    if (!this.directory) return this.documents.get(entry.id)?.revision ?? 0;
    const saved = JSON.parse(readFileSync(this.fileFor(entry), 'utf8'));
    const revision = saved.version === 1 ? 0 : saved.revision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error(`Saved project revision is invalid: ${entry.id}`);
    return revision;
  }

  /** Stored projects, newest first, plus which one is open. */
  list() {
    return {
      active: this.index.active,
      projects: [...this.index.projects]
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .map(entry => ({ id: entry.id, title: entry.title || entry.id, updatedAt: entry.updatedAt || null,
          temporary: Boolean(entry.temporary) })),
    };
  }

  /**
   * Which project is open, without copying it.
   *
   * `snapshot()` deep-clones the project so a caller can hold it safely, which on an imported
   * campaign is hundreds of megabytes; callers that only need the identity must not pay that.
   */
  identity() {
    return { projectId: this.index.active, title: this.project?.title ?? null, revision: this.revision,
      temporary: Boolean(this.activeEntry()?.temporary) };
  }

  snapshot() {
    return { project: structuredClone(this.project), revision: this.revision,
      projectId: this.index.active, title: this.project.title ?? null,
      temporary: Boolean(this.activeEntry()?.temporary) };
  }

  /**
   * Splits a project that still keeps its assets as base64 inside one JSON file.
   *
   * The store has written the folder format for a while, but an installation that predates it — or
   * a project copied in by hand — still holds every texture, sound and model as a data URL inside a
   * single document. That is the format the person meant when they said a project should store its
   * assets in their own formats: a hundred-megabyte `project.json` that has to be parsed whole to
   * read one number, cannot be diffed, and grows again on every save.
   *
   * Opening the project is the moment to split it, and the split is exactly what the next save
   * would have done. A folder document is left alone, so this is idempotent, and a read-only
   * installation keeps working because a failure here only warns.
   */
  migrateEntry(entry, index = this.index) {
    if (!this.directory || !entry) return false;
    // A read-only folder is a reason to stop trying, not a reason to warn on every start.
    this.migrationFailures = this.migrationFailures ?? new Set();
    if (this.migrationFailures.has(entry.id)) return false;
    // The write replaces the index, so it has to mutate the entry inside the copy that becomes it.
    const next = structuredClone(index);
    const target = next.projects?.find(candidate => candidate.id === entry.id) ?? entry;
    let previousFile, saved;
    try {
      previousFile = this.fileFor(target);
      if (!existsSync(previousFile)) return false;
      saved = JSON.parse(readFileSync(previousFile, 'utf8'));
      // Already a folder: nothing to split, so this is safe to run on every start.
      if (isFolderDocument(saved)) return false;
    } catch (error) {
      this.migrationFailures.add(entry.id);
      console.warn(`OpenDLE studio: ${entry.id} could not be checked for its storage format: ${error.message}`);
      return false;
    }
    let project, revision;
    try { ({ project, revision } = readSaved(previousFile)); }
    catch (error) {
      // A document that cannot be read is the loader's problem to report, not this one's.
      return false;
    }
    // A migration of a project that is not the open one must not replace what is open.
    const open = target.id === next.active ? null : { project: this.project, revision: this.revision };
    try {
      this.persist(target, project, revision, next);
    } catch (error) {
      this.migrationFailures.add(entry.id);
      console.warn(`OpenDLE studio: ${entry.id} stays in one file for now: ${error.message}`);
      return false;
    }
    if (open) {
      this.project = open.project;
      this.revision = open.revision;
    }
    // The payloads are files beside the document now, so the old single file is a second, inline
    // copy of everything. It is only removed once the folder names every asset file it holds, so a
    // half-written folder cannot take the last complete copy with it.
    if (dirname(previousFile) !== dirname(this.fileFor(target)) && this.folderComplete(target)) {
      try { rmSync(previousFile, { force: true }); }
      catch (error) { console.warn(`OpenDLE studio: the old ${basename(previousFile)} could not be removed: ${error.message}`); }
    }
    return true;
  }

  /**
   * Splits every project the store lists, not just the one this start opened.
   *
   * Migration on open leaves a project untouched until somebody opens it, which is fine for a
   * document whose payloads are already files (checking one costs one small `project.json`) and
   * wrong for the ones that are not: they keep growing on every save and cannot be read. One
   * wasted read per folder-format project buys converting the rest on the first start.
   */
  migrateStoredProjects() {
    for (const entry of [...this.index.projects]) this.migrateEntry(entry);
  }

  /** True when every asset file a saved folder document names is on disk. */
  folderComplete(entry) {
    let saved;
    try { saved = JSON.parse(readFileSync(this.fileFor(entry), 'utf8')); } catch { return false; }
    if (!isFolderDocument(saved)) return false;
    const directory = dirname(this.fileFor(entry));
    for (const asset of saved.project.assets || []) {
      if (typeof asset.file !== 'string' || !asset.file) continue;
      if (!existsSync(resolve(directory, asset.file))) return false;
    }
    return true;
  }

  open(id, { snapshot = true } = {}) {
    const entry = this.index.projects.find(candidate => candidate.id === id);
    if (!entry) {
      const error = new Error(`Unknown project: ${id}`);
      error.status = 404;
      throw error;
    }
    let project, revision;
    if (this.directory) {
      const file = this.fileFor(entry);
      if (!existsSync(file)) {
        const error = new Error(`Project file is missing: ${entry.file}`);
        error.status = 404;
        throw error;
      }
      ({ project, revision } = readSaved(file));
      this.migrateEntry(entry);
    } else {
      const saved = this.documents.get(entry.id);
      if (!saved) {
        const error = new Error(`This studio has no project folder; reopened projects need one`);
        error.status = 404;
        throw error;
      }
      ({ project, revision } = saved);
    }
    // The same upgrades the project opened at start-up gets: a document behaves the same way
    // however it was opened, and a picker that skipped them refused a project the constructor had
    // already repaired in memory.
    upgradePickupReach(project);
    refreshShippedShaders(project);
    validateProject(project);
    const index = { ...this.index, active: entry.id };
    this.saveIndex(index);
    // The caller that is about to send a document to a client does not need this copy on top of
    // the one it is building: a project of three large models is half a gigabyte per clone.
    this.project = snapshot ? structuredClone(project) : project;
    this.revision = revision;
    this.index = index;
    return snapshot ? this.snapshot() : null;
  }

  /**
   * Stores a project as the open one: a document that came from an import, a file or a
   * draft has no file of its own yet, so it gets one instead of overwriting whichever
   * project was open before.
   *
   * A `temporary` project is the working copy of an import: it lives in one fixed slot
   * (`projects/temporary/project.json`) so importing another game replaces it instead of piling
   * up entries, and it is reopened on the next start. Saving it promotes it to a real
   * project under its title, after which a new import cannot overwrite it.
   */
  adopt(project, title = project?.title, { temporary = false } = {}) {
    project = prepareProceduralRamps(this.hydrateAssets(project));
    const index = structuredClone(this.index);
    const id = temporary ? TEMPORARY_ID : unusedProjectId(title, index);
    let entry = index.projects.find(candidate => candidate.id === id);
    const revision = Math.max(this.entryRevision(entry), temporary ? index.temporaryRevision || 0 : 0) + 1;
    if (temporary) index.temporaryRevision = revision;
    if (!entry) {
      entry = { id, title: title || project.title || 'Project', file: join('projects', id, PROJECT_FILE),
        updatedAt: null, ...(temporary ? { temporary: true } : {}) };
      index.projects.push(entry);
    }
    if (temporary) entry.temporary = true;
    entry.title = project.title || title || entry.title;
    entry.updatedAt = new Date().toISOString();
    index.active = entry.id;
    return this.persist(entry, project, revision, index);
  }

  /**
   * The project as a client should receive it: the document, with each stored payload left as the
   * file it already is.
   *
   * A project holding three large models is 490 MB of base64, which V8 refuses to turn into one
   * string at all — `JSON.stringify` answered "Invalid string length" and the editor could not open
   * the project it had just saved. Nothing is lost by leaving the bytes out: the folder already
   * holds them, one file each, and a client fetches the ones it needs
   * (`GET /api/project/asset`). Assets that were never saved still carry their `src`, because there
   * is no file to name yet.
   */
  clientDocument(entry = this.activeEntry()) {
    const source = this.project;
    const document = { ...structuredClone({ ...source, assets: [] }) };
    document.assets = (source.assets || []).map(asset => {
      const copy = { ...asset };
      if (typeof copy.file === 'string' && copy.file) delete copy.src;
      return copy;
    });
    if (source.assets === undefined) delete document.assets;
    return { project: document, revision: this.revision, projectId: entry?.id ?? this.index.active,
      title: document.title ?? null, temporary: Boolean(entry?.temporary) };
  }

  /** Where one stored asset payload is on disk, its size and its mime type. */
  assetPayloadFile(file) {
    const path = this.referencedSource(file);
    if (!path) {
      const error = new Error(`${file} is not in this project folder`);
      error.status = 404;
      throw error;
    }
    return { path, size: statSync(path).size, mime: assetMime(file) };
  }

  /**
   * Where a payload file the document names lives right now: beside the open project, or in the
   * upload cache. `null` when it is in neither.
   */
  referencedSource(path) {
    for (const directory of [this.activeFolder(), this.directory]) {
      if (directory && folderFileExists(directory, path)) return folderFilePath(directory, path);
    }
    return null;
  }

  /** The bytes of a payload file the open project names, for an export that has to ship them. */
  readAssetFile(path) {
    const source = this.referencedSource(path);
    return source ? readFileSync(source) : null;
  }

  /** The folder of the open project, which is where its asset files live. */
  activeFolder() {
    // A store without a folder keeps its projects in memory; there is no file to name.
    if (!this.directory) return null;
    const entry = this.activeEntry();
    return entry ? dirname(this.fileFor(entry)) : null;
  }

  /**
   * Fills in the payloads of a document that names its asset files instead of carrying them.
   *
   * A save used to post every payload inside one JSON body. A project with a 216 MB model cannot
   * do that: the body was refused as too large, and building it in the editor cost hundreds of
   * megabytes on every automatic save, which is what took the renderer down while an object was
   * being dragged. The editor now uploads a payload once (`storeAssetPayload`) and sends the file
   * the upload answered, so a save is the size of its document.
   */
  hydrateAssets(project) {
    const folder = this.activeFolder();
    for (const asset of project?.assets || []) {
      if (typeof asset.src === 'string' && asset.src) continue;
      if (typeof asset.file !== 'string' || !asset.file) continue;
      // A model (or HDR sky) stays a reference: `writeProject` links its file into the folder being written.
      if (payloadByFile(asset) && folder && folderFileExists(folder, asset.file)) continue;
      // Beside the project the document belongs to, or in the upload cache for a payload that
      // arrived before its project did.
      const bytes = (folder ? readFolderFile(folder, asset.file) : null)
        || (this.directory ? readFolderFile(this.directory, asset.file) : null);
      if (!bytes) {
        const error = new Error(`Asset "${asset.name || asset.id}" names ${asset.file}, which is not in this project folder. Import it again.`);
        error.status = 409;
        throw error;
      }
      asset.src = assetDataUrl(asset.file, asset.srcMime, bytes);
    }
    return project;
  }

  /**
   * Writes one uploaded payload beside the project and answers the path it was given.
   *
   * The bytes stream to a temporary file while they are hashed, so the server's memory does not
   * grow with the model being imported: what it takes is the same file on disk that the document
   * will name. Identical bytes land on the same name, so uploading a payload twice costs one file.
   */
  async storeAssetPayload({ name, mime, stream, limit = 1024 * 1024 * 1024 }) {
    if (!this.directory) {
      const error = new Error('This studio has no project folder to store an asset in');
      error.status = 409;
      throw error;
    }
    const folder = this.activeFolder();
    const assets = folder ? join(folder, ASSET_DIRECTORY) : join(this.directory, UPLOAD_DIRECTORY, ASSET_DIRECTORY);
    mkdirSync(assets, { recursive: true });
    const temporary = join(assets, `.upload-${randomUUID()}`);
    const hash = createHash('sha1');
    let bytes = 0;
    try {
      await pipeline(stream, async function * (source) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > limit) {
            const error = new Error(`An asset payload may be at most ${Math.round(limit / (1024 * 1024))} MiB`);
            error.status = 413;
            throw error;
          }
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(temporary));
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    if (!bytes) {
      rmSync(temporary, { force: true });
      const error = new Error('An asset payload cannot be empty');
      error.status = 400;
      throw error;
    }
    const stored = assetFileName({ name }, String(mime || ''), hash.digest('hex'));
    const file = folder ? `${ASSET_DIRECTORY}/${stored}` : `${UPLOAD_DIRECTORY}/${ASSET_DIRECTORY}/${stored}`;
    renameSync(temporary, folder ? join(folder, file) : join(this.directory, file));
    return { file, bytes };
  }

  /**
   * Saves over the open project.
   *
   * `replaceStale` is how a studio that has been editing while something else — a second
   * window, the MCP client, an agent — saved the same project gets its own edits to disk:
   * the copy it replaces is written beside the project first, so a last-write-wins save
   * still loses nothing. Identity is not negotiable that way: a save aimed at a project
   * that is no longer the open one would write the wrong file.
   */
  update(project, revision, projectId = this.index.active, { replaceStale = false } = {}) {
    if (projectId !== this.index.active) {
      const error = new Error('Another window opened a different project. Open this project again before saving.');
      error.status = 409;
      error.code = 'inactive-project';
      throw error;
    }
    const stale = revision !== this.revision;
    if (stale && !replaceStale) {
      const error = new Error('Project changed in another client. Reload the server project before saving.');
      error.status = 409;
      error.code = 'stale-revision';
      error.revision = this.revision;
      throw error;
    }
    project = prepareProceduralRamps(this.hydrateAssets(project));
    // A studio that has never saved anything stores the first save as a project.
    if (!this.activeEntry()) return this.adopt(project);
    const index = structuredClone(this.index);
    let entry = index.projects.find(candidate => candidate.id === index.active);
    const temporary = entry.temporary ? { ...entry } : null;
    // Saving a temporary import makes it a real project under its own title, so the next
    // import replaces the temporary slot instead of this work.
    if (entry.temporary) entry = this.promote(entry, project, index);
    const nextRevision = this.revision + 1;
    entry.title = project.title || entry.title;
    entry.updatedAt = new Date().toISOString();
    // A promoted import keeps its replaced copy beside the temporary slot, where its assets
    // already are; the destination folder has only the files the new document names.
    const superseded = stale ? this.supersede(temporary && temporary.id !== entry.id ? temporary : entry) : null;
    return this.persist(entry, project, nextRevision, index, temporary?.id !== entry.id ? temporary : null,
      superseded);
  }

  /**
   * Writes the document this save is about to replace beside the project, and answers with
   * the files it names so the save's cleanup keeps them. Without that the backup would
   * point at asset and section files the new document no longer uses, and be unreadable.
   */
  supersede(entry) {
    if (!this.directory) return null;
    const file = this.fileFor(entry);
    if (!existsSync(file)) return null;
    const directory = dirname(file);
    const name = `superseded-rev${this.revision}.json`;
    const { document, files, referenced } = packProject(this.project, { revision: this.revision, immutableSections: true });
    const paths = [...files.map(payload => payload.path), ...referenced];
    pruneSuperseded(directory);
    writeFileSync(join(directory, `${name}.tmp`), documentBytes(document), { mode: 0o600 });
    renameSync(join(directory, `${name}.tmp`), join(directory, name));
    const manifest = `${join(directory, `superseded-rev${this.revision}`)}.files`;
    writeFileSync(`${manifest}.tmp`, JSON.stringify(paths), { mode: 0o600 });
    renameSync(`${manifest}.tmp`, manifest);
    return { file: join(directory, name), keep: new Set(paths) };
  }

  /** Moves a temporary project into its own entry and removes the temporary slot. */
  promote(entry, project, index) {
    const id = unusedProjectId(project.title || entry.title, index);
    const promoted = { id, title: project.title || entry.title, file: join('projects', id, PROJECT_FILE), updatedAt: new Date().toISOString() };
    index.projects.push(promoted);
    index.projects = index.projects.filter(candidate => candidate.id !== entry.id);
    index.active = id;
    return promoted;
  }
}
