import test from 'node:test';
import assert from 'node:assert/strict';
import { engineTweaks, ENGINE_TWEAK_KEYS, splitEngineTweaks } from '../shared/engine-tweaks.js';
import { gameSettings } from '../shared/game-settings.js';

test('editor rendering tweaks migrate jump-only preferences and remain typed', () => {
  const defaults = engineTweaks(), migrated = engineTweaks({ jumping: false });
  assert.equal(defaults.jumping, true);
  assert.deepEqual(migrated, { ...defaults, jumping: false });
  assert.deepEqual(Object.keys(defaults), ENGINE_TWEAK_KEYS);
  assert.equal(engineTweaks({ resolution: 1.5 }).resolution, 1.5);
  for (const value of [null, [], { resolution: 3 }, { muted: 1 }, { fov: '70' }, { unknown: 1 }])
    assert.throws(() => engineTweaks(value));
});

test('the PBR detail distances are tweaks like any other, and are ordered', () => {
  const defaults = engineTweaks();
  assert.equal(defaults.materialNormalDistance, 1536);
  assert.equal(defaults.materialDetailDistance, 768);
  // Full detail is the nearer of the two: a material cannot lose its normal map before it loses
  // its roughness without the rule meaning the opposite of what it says.
  assert.ok(defaults.materialDetailDistance <= defaults.materialNormalDistance);
  const tuned = engineTweaks({ materialNormalDistance: 4096, materialDetailDistance: 0 });
  assert.equal(tuned.materialNormalDistance, 4096);
  assert.equal(tuned.materialDetailDistance, 0, 'zero is a valid distance: never draw the detail maps');
  assert.throws(() => engineTweaks({ materialNormalDistance: -1 }), /Invalid game setting/);
  assert.throws(() => engineTweaks({ materialDetailDistance: 99999 }), /Invalid game setting/);
});

test('virtual-mesh settings default on and validate their quality and memory limits', () => {
  const defaults = engineTweaks();
  assert.equal(defaults.virtualMeshEnabled, true);
  assert.equal(defaults.virtualMeshErrorThresholdPx, 2);
  assert.equal(defaults.virtualMeshMemoryBudgetMB, 256);
  assert.deepEqual(engineTweaks({ virtualMeshEnabled: false }), { ...defaults, virtualMeshEnabled: false });
  assert.throws(() => engineTweaks({ virtualMeshEnabled: 1 }), /must be a boolean/);
  assert.throws(() => engineTweaks({ virtualMeshErrorThresholdPx: 0 }), /between 0.25 and 8/);
  assert.throws(() => engineTweaks({ virtualMeshMemoryBudgetMB: 40 }), /in steps of 32/);
});

test('virtual-mesh renderer settings stay out of gameplay settings', () => {
  const { gameplay, virtualMesh } = splitEngineTweaks();
  assert.doesNotThrow(() => gameSettings(gameplay));
  assert.deepEqual(virtualMesh, {
    virtualMeshEnabled: true,
    // The editor's own 3D view does not bake unless asked: see `virtualMeshInEditor`.
    virtualMeshInEditor: false,
    virtualMeshErrorThresholdPx: 2,
    virtualMeshMemoryBudgetMB: 256,
    // 0 asks the machine: the budget is otherwise derived from `navigator.deviceMemory`.
    modelTextureBudgetMP: 0,
  });
  assert.equal('virtualMeshEnabled' in gameplay, false);
  assert.equal('modelTextureBudgetMP' in gameplay, false, 'a browser-build setting is not a game setting');
});
