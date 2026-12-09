// A model's bytes, held only while something is about to read them.
//
// A saved model is a file beside its project, and the document names that file instead of carrying
// the bytes. Inflating every model to a base64 `src` cost 1.33 bytes of string per byte of model,
// in the server and again in the editor, for every model in the library whether a level placed it
// or not: 600 MB of strings for a 480 MB project that drew two of its five models.
//
// The bytes of a model held by reference are fetched by the page that needs them (see
// `public/model-payloads.js`) and kept here, raw, under the asset's payload key. Everything that
// reads a model synchronously — collision, bounds, the renderer — asks `modelPayload`, which also
// still answers for a model whose bytes are an embedded `data:` URL (one just imported and not yet
// saved, a built-in ramp, an old project).
//
// The bytes are a working copy, not a cache: once a scene has decoded a model the GPU holds what is
// drawn, and the editor lets the bytes go (`releaseModelPayloads`) until a rebuild, a collider or a
// playtest needs them again. Whatever was derived from them and is keyed by the same payload (a
// model's triangles) is dropped with them through `onModelPayloadRelease`.
import { decodeDataURI } from './gltf.js';

const held = new Map();
const releaseListeners = new Set();

/** Calls `listener(key)` whenever a held payload is let go. */
export function onModelPayloadRelease(listener) {
  releaseListeners.add(listener);
  return () => releaseListeners.delete(listener);
}

// A sky picture no `<img>` can show is read only by the sky decoder, once, while a scene is built —
// so like a model it stays a file: an 8K EXR is 63 MB of base64 the server and the page held for as
// long as the project was open.
const FILE_SKY_FORMATS = new Set(['exr', 'hdr', 'dds']);

/** Whether a stored asset is handed to clients as the file it is, rather than as an embedded `src`. */
export function payloadByFile(asset) {
  if (asset?.kind === 'model') return true;
  if (asset?.kind !== 'sky') return false;
  const format = String(asset.format || String(asset.file || '').match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  return FILE_SKY_FORMATS.has(format);
}

let payloadFetcher = null;
/** How this page reads a payload held by file: the studio asks its server, the game fetches the URL. */
export function setPayloadFetcher(fetcher) { payloadFetcher = fetcher; }

/** The bytes of an asset, read from its embedded `src` or fetched from the file it names. */
export async function fetchPayload(asset) {
  if (embeddedPayload(asset)) return decodeDataURI(asset.src);
  if (typeof asset?.file !== 'string' || !asset.file) throw new Error(`${asset?.name || 'An asset'} has no bytes`);
  if (payloadFetcher) return payloadFetcher(asset);
  const response = await fetch(asset.file);
  if (!response.ok) throw new Error(`${asset.file} could not be loaded (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Whether an asset's bytes are in its `src` rather than in a file the page has to fetch. */
export function embeddedPayload(asset) {
  return typeof asset?.src === 'string' && asset.src.startsWith('data:');
}

/**
 * What identifies a model's bytes: its embedded `src`, or the file or URL that holds them. Files are
 * named after their content, so a new payload is always a new key.
 */
export function modelPayloadKey(asset) {
  if (!asset) return null;
  if (embeddedPayload(asset)) return asset.src;
  if (typeof asset.src === 'string' && asset.src) return `url:${asset.src}`;
  if (typeof asset.file === 'string' && asset.file) return `file:${asset.file}`;
  return null;
}

/** The bytes of a model asset, or `null` while a model held by reference has not been fetched. */
export function modelPayload(asset) {
  if (embeddedPayload(asset)) return decodeDataURI(asset.src);
  const key = modelPayloadKey(asset);
  return key ? held.get(key) ?? null : null;
}

/** Whether `modelPayload` can answer for this asset without a fetch. */
export function modelPayloadReady(asset) {
  if (embeddedPayload(asset)) return true;
  const key = modelPayloadKey(asset);
  return Boolean(key && held.has(key));
}

export function holdModelPayload(asset, bytes) {
  const key = modelPayloadKey(asset);
  if (key && !embeddedPayload(asset)) held.set(key, bytes);
}

/** Lets go of every held payload whose key is not in `keep`. */
export function releaseModelPayloads(keep = new Set()) {
  for (const key of [...held.keys()]) {
    if (keep.has(key)) continue;
    held.delete(key);
    for (const listener of releaseListeners) listener(key);
  }
}

/** How many bytes of model are held right now, for the memory report. */
export function heldModelPayloadBytes() {
  let total = 0;
  for (const bytes of held.values()) total += bytes.byteLength;
  return { models: held.size, bytes: total };
}

// Map arrays that never name an asset and are the bulk of a large level.
const GEOMETRY_KEYS = new Set(['vertices', 'walls', 'sectors', 'lines', 'sides']);
const referenced = new WeakMap();

/**
 * Every model asset a project can draw or collide with while its open level runs: whatever names a
 * model id anywhere in the project except the asset table and the campaign's other levels.
 * Entities, painted foliage, spawn actions and actor templates all name models by id, so the id is
 * looked for rather than each field that can hold it.
 */
export function referencedModelAssets(project) {
  if (!project || typeof project !== 'object') return [];
  if (referenced.has(project)) return referenced.get(project);
  const models = new Map((project.assets || []).filter(asset => asset?.kind === 'model').map(asset => [asset.id, asset]));
  const found = new Set();
  const seen = new Set();
  const visit = (value, depth) => {
    if (typeof value === 'string') { if (models.has(value)) found.add(value); return; }
    if (!value || typeof value !== 'object' || depth > 64 || seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      // Height fields and vertex lists are long runs of numbers.
      if (typeof value[0] === 'number') return;
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      if (GEOMETRY_KEYS.has(key) && Array.isArray(item)) continue;
      // The campaign's levels are the maps that are not open.
      if (depth === 1 && key === 'levels' && value === project.game) continue;
      visit(item, depth + 1);
    }
  };
  if (models.size) {
    for (const [key, item] of Object.entries(project)) if (key !== 'assets') visit(item, 1);
  }
  const result = [...found].map(id => models.get(id));
  referenced.set(project, result);
  return result;
}
