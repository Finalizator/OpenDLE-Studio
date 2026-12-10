import { GAME_SETTINGS, validateSetting } from './game-settings.js';

// Settings that belong to the browser build rather than to a game: a GZDoom menu has no row for
// them, and an imported game's classic menus have no Controls page at all, so the editor is where
// they live. Controllers are here for exactly that reason.
export const ENGINE_TWEAK_KEYS = ['jumping', 'bunnyhop', 'bunnyhopGain', 'fov', 'renderResolution', 'resolution',
  'brightness', 'masterVolume', 'muted', 'gamepadEnabled', 'gamepadDeadzone', 'gamepadLookSensitivity', 'gamepadInvertY', 'gamepadRumble',
  'materialNormalDistance', 'materialDetailDistance', 'virtualMeshEnabled', 'virtualMeshInEditor', 'virtualMeshErrorThresholdPx', 'virtualMeshMemoryBudgetMB',
  'modelTextureBudgetMP'];
// Browser-build settings: what a game's own menus have no row for. `modelTextureBudgetMP` is 0
// unless somebody sets it, which means "ask the machine" (see shared/model-texture-budget.js).
export const VIRTUAL_MESH_SETTINGS = {
  virtualMeshEnabled: { value: true },
  // The editor's 3D view is for editing, and baking the virtual mesh for it costs about a
  // gigabyte of renderer memory while it runs: the mapper turns it on when they want to see it.
  virtualMeshInEditor: { value: false },
  virtualMeshErrorThresholdPx: { value: 2, min: 0.25, max: 8, step: 0.25 },
  virtualMeshMemoryBudgetMB: { value: 256, min: 32, max: 2048, step: 32 },
  modelTextureBudgetMP: { value: 0, min: 0, max: 4096, step: 64 },
};

function validateVirtualMeshSetting(key, value) {
  const spec = VIRTUAL_MESH_SETTINGS[key];
  if (!spec) return null;
  if (key === 'virtualMeshEnabled' || key === 'virtualMeshInEditor') {
    if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
    return value;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < spec.min || number > spec.max ||
    Math.round(number / spec.step) * spec.step !== number) {
    throw new Error(`${key} must be between ${spec.min} and ${spec.max} in steps of ${spec.step}`);
  }
  return number;
}

export function engineTweaks(stored = {}) {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Engine tweaks must be an object');
  for (const key of Object.keys(stored)) if (!ENGINE_TWEAK_KEYS.includes(key)) throw new Error(`Unknown engine tweak ${key}`);
  return Object.fromEntries(ENGINE_TWEAK_KEYS.map(key => {
    const value = stored[key];
    if (Object.hasOwn(VIRTUAL_MESH_SETTINGS, key)) {
      return [key, Object.hasOwn(stored, key) ? validateVirtualMeshSetting(key, value) : VIRTUAL_MESH_SETTINGS[key].value];
    }
    return [key, Object.hasOwn(stored, key) ? validateSetting(key, value) : GAME_SETTINGS[key].value];
  }));
}

export function splitEngineTweaks(stored = {}) {
  const values = engineTweaks(stored);
  const gameplay = {}, virtualMesh = {};
  for (const [key, value] of Object.entries(values)) {
    (Object.hasOwn(VIRTUAL_MESH_SETTINGS, key) ? virtualMesh : gameplay)[key] = value;
  }
  return { gameplay, virtualMesh };
}
