// Fetches the bytes of the models a project's open level uses, and lets go of the rest.
//
// See `shared/model-payload.js`: a saved model is a file the document names, and its bytes live in
// memory only while something placed in the open level (or asked for explicitly) needs them.
import { embeddedPayload, holdModelPayload, modelPayloadKey, modelPayloadReady, referencedModelAssets,
  releaseModelPayloads } from '../shared/model-payload.js';

const inflight = new Map();

/** The models `project` needs whose bytes are not here yet. */
export function missingModelPayloads(project, extra = []) {
  return [...referencedModelAssets(project), ...extra].filter(asset => asset && !modelPayloadReady(asset));
}

/**
 * Makes sure every model the open level uses (plus `extra`) can be read synchronously, and releases
 * held models nothing names any more. `fetchBytes(asset)` answers a `Uint8Array`.
 *
 * Answers the number of models it had to fetch. A model that fails to arrive is reported through
 * `onError` and left out, so one missing file costs that model rather than the level.
 */
export async function ensureModelPayloads(project, { fetchBytes, extra = [], onError = null, release = true } = {}) {
  const needed = [...referencedModelAssets(project), ...extra].filter(asset => asset && !embeddedPayload(asset));
  const keep = new Set();
  let fetched = 0;
  for (const asset of needed) {
    const key = modelPayloadKey(asset);
    if (!key) continue;
    keep.add(key);
    if (modelPayloadReady(asset)) continue;
    let pending = inflight.get(key);
    if (!pending) {
      pending = (async () => holdModelPayload(asset, await fetchBytes(asset)))();
      inflight.set(key, pending);
      pending.finally(() => { if (inflight.get(key) === pending) inflight.delete(key); }).catch(() => {});
    }
    try { await pending; fetched++; }
    catch (error) {
      if (onError) onError(error, asset);
      else throw error;
    }
  }
  // A key still being fetched for another caller is kept: that caller is about to use it.
  if (release) releaseModelPayloads(new Set([...keep, ...inflight.keys()]));
  return fetched;
}
