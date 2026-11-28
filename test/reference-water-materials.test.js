import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { createWaterMaterialSampler } from '../public/reference-water-materials.js';

test('sampler enforces limits and unsupported texture formats', () => {
  const first = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
  const second = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
  assert.throws(() => createWaterMaterialSampler([first, second], { maxMaterials: 1 }), /2 materials/);
  assert.throws(() => createWaterMaterialSampler([first, second], { maxTextures: 1 }), /2 textures/);
  assert.throws(() => createWaterMaterialSampler([new THREE.Material()]), TypeError);
  first.map.channel = 1;
  assert.throws(() => createWaterMaterialSampler([first]), /unsupported texture/);
  first.map.dispose(); second.map.dispose(); first.dispose(); second.dispose();
});

test('sampler updates scalar changes but requires a rebuild for structural changes', () => {
  const texture = new THREE.Texture(), material = new THREE.MeshBasicMaterial({ map: texture });
  const sampler = createWaterMaterialSampler([material]);
  assert.equal(sampler.textureCount, 1);
  material.opacity = 0.4;
  material.alphaTest = 0.3;
  sampler.update();
  material.transparent = true;
  assert.throws(() => sampler.update(), /rebuild/);
  material.transparent = false;
  material.map = null;
  assert.throws(() => sampler.update(), /rebuild/);
  sampler.dispose();
  sampler.dispose();
  assert.throws(() => sampler.update(), /disposed/);
  texture.dispose(); material.dispose();
});
