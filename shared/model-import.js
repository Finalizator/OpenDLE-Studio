/**
 * Turns a package's MODELDEF into model assets the renderer can draw.
 *
 * A MODELDEF block names an actor class, so the imported actor record gets a `model` field
 * holding the asset and the way it moves: `ROTATING` with a `Rotation-Vector` and
 * `Rotation-Speed`, and any `RollOffset`. Nothing about a particular mod is encoded here —
 * whatever the block says is what the actor does.
 */
import { dataURI } from './gltf.js';
import { objToGlb } from './obj-model.js';
import { parseModelDefs } from './modeldef.js';

const MESH_FORMATS = new Set(['obj']);

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'model';
}

/**
 * The package entry whose path ends with `file`, matched the way GZDoom matches names.
 *
 * A block's `Path` is tried first (`Path "models/foo/"` + `Model 0 "bar.obj"`), then the bare
 * name: without it, same-basename meshes in different folders came out "ambiguous" and the model
 * was dropped even though the definition said exactly where to look.
 */
function findMesh(files, file, path = '') {
  const cleaned = String(file).replace(/\\/g, '/');
  const prefix = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const candidates = prefix ? [`${prefix}/${cleaned}`, cleaned] : [cleaned];
  for (const candidate of candidates) {
    const hit = matchMesh(files, candidate);
    if (hit) return hit;
  }
  return null;
}

function matchMesh(files, file) {
  const wanted = String(file).replace(/\\/g, '/').toLowerCase();
  const base = wanted.split('/').pop();
  const suffixMatches = [], basenameMatches = [];
  for (const [name, entry] of files) {
    const path = name.replace(/\\/g, '/').toLowerCase();
    if (path === wanted) return { name, entry };
    if (path.endsWith(`/${wanted}`)) suffixMatches.push({ name, entry });
    if (path.split('/').pop() === base) basenameMatches.push({ name, entry });
  }
  const matches = suffixMatches.length ? suffixMatches : basenameMatches;
  if (matches.length > 1) throw new Error(`ambiguous model path ${file}: ${matches.map(match => match.name).join(', ')}`);
  return matches[0] || null;
}

/**
 * Adds a model asset for one MODELDEF mesh and returns its id, or null when the package does
 * not carry the file (a common, harmless case: a mod ships MD3s we cannot read yet).
 */
/** Every image a model's `usemtl` names may refer to, keyed by the name GZDoom looks up. */
function skinTextures(project) {
  const textures = new Map();
  // Flats first, then textures: GZDoom prefers a texture when both exist under one name.
  for (const asset of project.assets || []) {
    if (!asset.src || !['texture', 'flat'].includes(asset.kind)) continue;
    const key = String(asset.name || '').toUpperCase();
    if (asset.kind === 'texture' || !textures.has(key)) textures.set(key, asset);
  }
  return textures;
}

function importMesh(project, files, file, { warnings, owner, textures, path = '' }) {
  const format = String(file).split('.').pop().toLowerCase();
  if (!MESH_FORMATS.has(format)) {
    warnings.push(`${owner}: model ${file} uses .${format}, which is not imported yet; the actor is drawn as a sprite.`);
    return null;
  }
  let bytes;
  try {
    const found = findMesh(files, file, path);
    if (!found?.entry?.data) {
      warnings.push(`${owner}: model ${file} is not in the package; the actor is drawn as a sprite.`);
      return null;
    }
    bytes = objToGlb(Buffer.from(found.entry.data).toString('latin1'), { name: file, textures });
  } catch (error) {
    warnings.push(`${owner}: model ${file} could not be converted (${error.message}).`);
    return null;
  }
  const name = String(file).split('/').pop().slice(0, 100);
  const src = dataURI(bytes, 'model/gltf-binary');
  const existing = project.assets.find(asset => asset.kind === 'model' && asset.src === src);
  if (existing) return existing.id;
  const id = `asset_model_${slug(file)}`;
  const unique = project.assets.some(asset => asset.id === id) ? `${id}_${project.assets.length}` : id;
  project.assets.push({ id: unique, name, kind: 'model', format: 'glb', src, animations: [] });
  return unique;
}

/**
 * Applies every MODELDEF block to the actor of the same name. Returns the definitions that
 * matched an actor, for reporting.
 */
export function importModelDefs(project, { sources = [], files, warnings = [] } = {}) {
  if (!sources.length || !project?.actors?.length || !files) return [];
  const applied = [];
  const textures = skinTextures(project);
  const byName = new Map(project.actors.map(actor => [String(actor.name).toLowerCase(), actor]));
  for (const definition of parseModelDefs(sources)) {
    const actor = byName.get(definition.name.toLowerCase());
    if (!actor) continue;
    // Only the meshes a frame actually shows are converted.
    const used = new Set(definition.frames.map(frame => frame.model));
    const converted = project.assets.length;
    const assets = new Map();
    for (const model of definition.models) {
      if (used.size && !used.has(model.index)) continue;
      const assetId = importMesh(project, files, model.file, { warnings, owner: `MODELDEF ${definition.name}`, textures, path: definition.path });
      if (assetId) assets.set(model.index, assetId);
    }
    if (!assets.size) continue;
    const frames = definition.frames
      .filter(frame => assets.has(frame.model))
      .map(frame => ({ sprite: frame.sprite, letter: frame.letter, frame: frame.frame, assetId: assets.get(frame.model) }));
    if (!frames.length) {
      // A block that shows no frame is not an import: the meshes converted for it must not be
      // left behind in the asset library as models nothing refers to.
      project.assets.length = converted;
      continue;
    }
    // MODELDEF files declare one block per frame (`Model FloorLamp { FrameIndex LAMP A 0 0 }` x N),
    // and every one of them names the same actor class. Assigning the block wholesale meant only
    // the last declaration survived; GZDoom pushes a sprite model frame per block, so the frames
    // accumulate and the movement fields come from the block that stated them.
    const prior = actor.model || null;
    actor.model = {
      frames: prior ? [...prior.frames, ...frames] : frames,
      rotating: prior ? prior.rotating : definition.rotating,
      // GZDoom models are Z-up; the engine's world is (x, z, y), so the axis goes through the
      // same swap the mesh did.
      rotationVector: prior?.rotationVector ?? [definition.rotationVector[0], definition.rotationVector[2], definition.rotationVector[1]],
      rotationSpeed: prior?.rotationSpeed ?? definition.rotationSpeed,
      rollOffset: prior?.rollOffset ?? definition.rollOffset,
      pitchOffset: prior?.pitchOffset ?? definition.pitchOffset,
      angleOffset: prior?.angleOffset ?? definition.angleOffset,
      scale: prior?.scale ?? definition.scale,
      offset: prior?.offset ?? [definition.offset[0], definition.offset[2], definition.offset[1]],
    };
    applied.push({ name: definition.name, assetId: frames[0].assetId, rotating: definition.rotating });
  }
  return applied;
}

/** The model asset an actor shows on a sprite frame, or null. */
export function actorModelFor(actor, sprite, letter) {
  const model = actor?.model;
  if (!model) return null;
  const wanted = `${String(sprite || '').toUpperCase()}${String(letter || '').toUpperCase()}`;
  const frame = model.frames.find(entry => `${entry.sprite}${entry.letter}` === wanted);
  return frame ? frame.assetId : null;
}
