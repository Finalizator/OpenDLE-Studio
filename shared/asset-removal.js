// Removing an asset from a project, and every name of it.
//
// An asset id is written into objects, brushes, walls, sectors, the sky, the material list, sprite
// clips, event commands, the HUD and the skinned layers, and the project validator refuses a
// project whose references dangle. Deleting the asset alone therefore did not just leave a broken
// reference: it made the whole project unsaveable. This module finds every place the id is used —
// so the person can be told what will change — and clears them together, which is what makes
// "Remove from project" an honest action rather than a way to corrupt a map.

import { ENTITY_TYPES } from './project.js';

/** Fields that hold one asset id. */
const ASSET_FIELDS = ['assetId', 'spriteAsset', 'modelAsset', 'skyAsset', 'weaponAsset', 'musicAsset',
  'floorAsset', 'ceilingAsset', 'texture'];

/** Fields that hold a map of names to asset ids. */
const ASSET_MAP_FIELDS = ['weaponAssets', 'channels', 'sides'];

/** Fields that hold an array of bare asset ids. */
const ASSET_LIST_FIELDS = ['frames'];

const MAX_DEPTH = 24;

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * An event command, rather than an object.
 *
 * A command's image field treats an empty string as "not chosen yet", which is what a cleared
 * reference has to become; an object's `assetId` (a sound or a projector) must be absent instead,
 * because an empty id there fails validation. Both are asset fields, so the difference matters.
 */
const isCommand = owner => typeof owner?.type === 'string' && !ENTITY_TYPES.includes(owner.type);

/**
 * Every place one asset is used, as `{ label, clear }`.
 *
 * The caller uses the labels to say what will change and the clears to do it, so the report and the
 * edit cannot disagree about which references were cleared.
 */
/** A readable name for the record a reference lives in, when it has one. */
const nameOf = value => (typeof value?.name === 'string' && value.name.trim() ? value.name.trim() : '');

export function assetSites(project, id) {
  const sites = [];
  const visit = (value, path, depth, owner) => {
    if (depth > MAX_DEPTH || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) {
        const item = value[index];
        if (typeof item === 'string' && item === id) {
          sites.push({ label: nameOf(owner) ? `${nameOf(owner)}: frames` : `${path}[${index}]`,
            clear: () => { value.splice(index, 1); } });
          continue;
        }
        visit(item, `${path}[${index}]`, depth + 1, owner);
      }
      return;
    }
    // The nearest record with a name is what a person recognises in the question.
    const self = nameOf(value) ? value : owner;
    for (const [key, entry] of Object.entries(value)) {
      if (ASSET_FIELDS.includes(key)) {
        if (entry === id) sites.push({ label: nameOf(self) ? `${nameOf(self)}: ${key}` : `${path}.${key}`,
          clear: () => { if (key === 'assetId' && isCommand(value)) value[key] = ''; else delete value[key]; } });
        continue;
      }
      if (ASSET_MAP_FIELDS.includes(key) && isPlainObject(entry)) {
        for (const [name, mapped] of Object.entries(entry)) {
          if (mapped !== id) continue;
          sites.push({ label: nameOf(self) ? `${nameOf(self)}: ${key} ${name}` : `${path}.${key}.${name}`,
            clear: () => { delete entry[name]; } });
        }
        continue;
      }
      if (ASSET_LIST_FIELDS.includes(key) && Array.isArray(entry)) {
        for (let index = entry.length - 1; index >= 0; index--) {
          if (entry[index] !== id) continue;
          sites.push({ label: nameOf(self) ? `${nameOf(self)}: ${key}` : `${path}.${key}[${index}]`,
            clear: () => { entry.splice(index, 1); } });
        }
        continue;
      }
      visit(entry, `${path}.${key}`, depth + 1, self);
    }
  };
  for (const [key, value] of Object.entries(project || {})) {
    // The asset list itself is the thing being removed, not a use of it.
    if (key === 'assets') continue;
    visit(value, key, 0, null);
  }
  return sites;
}

/** What removing an asset would touch, for the question the editor asks first. */
export function assetUsage(project, id) {
  return assetSites(project, id).map(site => site.label);
}

/**
 * Removes one asset and clears every reference to it.
 *
 * Returns what changed so the caller can report it. An asset that is not in the project is a no-op
 * rather than an error: the tile a person clicked may already be stale.
 */
export function removeAsset(project, id) {
  const asset = (project.assets || []).find(item => item.id === id) || null;
  const sites = assetSites(project, id);
  for (const site of sites) site.clear();
  project.assets = (project.assets || []).filter(item => item.id !== id);
  // A material with no maps left is a record the validator refuses, and a sprite clip with no
  // frames is an animation that can only fail: both go with the last picture they needed.
  const materials = [];
  project.materials = (project.materials || []).filter(material => {
    const used = Object.values(material.channels || {}).some(Boolean)
      || Object.values(material.preview?.channels || {}).some(Boolean);
    if (!used) materials.push(material.name || material.id);
    return used;
  });
  const clips = [], clipIds = new Set();
  project.spriteClips = (project.spriteClips || []).filter(clip => {
    if (clip.frames?.length) return true;
    clips.push(clip.name || clip.id);
    clipIds.add(clip.id);
    return false;
  });
  if (clipIds.size) clearClipReferences(project, clipIds);
  return { asset, cleared: sites.length, materials, clips };
}

/** Drops commands and state mappings that name a sprite clip which no longer exists. */
function clearClipReferences(project, clipIds) {
  const visit = (value, depth) => {
    if (depth > MAX_DEPTH || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    for (const [key, entry] of Object.entries(value)) {
      if ((key === 'clipId' || key === 'impactClipId' || key === 'spriteClip') && clipIds.has(entry)) {
        delete value[key];
        continue;
      }
      if (key === 'spriteStates' && isPlainObject(entry)) {
        for (const [state, clip] of Object.entries(entry)) if (clipIds.has(clip)) delete entry[state];
        continue;
      }
      visit(entry, depth + 1);
    }
  };
  visit(project, 0);
}
