import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { createWaterMaterialAtlas } from '../public/reference-water-atlas.js';

function map(width, height, value = 0) {
  const image = new THREE.DataTexture(new Uint8Array(width * height * 4).fill(value), width, height);
  image.minFilter = image.magFilter = THREE.NearestFilter;
  image.needsUpdate = true;
  return image;
}

test('packs more textures than the direct GPU sampler limit without resizing images', () => {
  const maps = Array.from({ length: 20 }, (_, i) => map(2, 2, i));
  const materials = maps.map(texture => new THREE.MeshBasicMaterial({ map: texture }));
  const atlas = createWaterMaterialAtlas(materials, { maxSize: 16 });
  assert.equal(atlas.textureCount, 20);
  assert.equal(atlas.materialCount, 20);
  assert.equal(atlas.atlas.image.data.length, atlas.atlas.image.width * atlas.atlas.image.height * 4);
  for (let i = 0; i < materials.length; i++) {
    const rect = atlas.records.image.data.subarray(i * 40 + 4, i * 40 + 8);
    assert.deepEqual([...rect.slice(2)], [2, 2]);
    assert.equal(atlas.atlas.image.data[(rect[1] * atlas.atlas.image.width + rect[0]) * 4], i);
  }
  atlas.dispose(); materials.forEach(material => material.dispose()); maps.forEach(texture => texture.dispose());
});

test('refreshes changed pixel data, and rejects structural or unsupported changes', () => {
  const texture = map(1, 1, 2), material = new THREE.MeshBasicMaterial({ map: texture });
  const atlas = createWaterMaterialAtlas([material], { maxSize: 16 });
  texture.image.data[0] = 50;
  texture.needsUpdate = true;
  atlas.update();
  assert.equal(atlas.atlas.image.data[0], 50);
  texture.image = { data: new Uint8Array(8), width: 2, height: 1 };
  texture.needsUpdate = true;
  assert.throws(() => atlas.update(), /dimensions changed/);
  texture.image = { data: new Uint8Array(4), width: 1, height: 1 };
  texture.minFilter = THREE.LinearFilter;
  assert.throws(() => atlas.update(), /filtering changed/);
  texture.magFilter = THREE.LinearFilter;
  assert.throws(() => atlas.update(), /filtering changed/);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.channel = 1;
  assert.throws(() => atlas.update(), /UV channel 0/);
  atlas.dispose(); atlas.dispose();
  assert.throws(() => atlas.update(), /disposed/);
  material.dispose(); texture.dispose();
});

test('packs and refreshes mip levels in linear light for sRGB textures', () => {
  const texture = map(2, 2), material = new THREE.MeshBasicMaterial({ map: texture });
  texture.image.data.set([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  texture.minFilter = THREE.LinearMipmapLinearFilter; texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  const atlas = createWaterMaterialAtlas([material], { maxSize: 16 });
  assert.deepEqual([...atlas.records.image.data.slice(32, 36)], [0, 2, 1, 1]);
  const [x, y, width, height] = atlas.mips.image.data.slice(4, 8);
  assert.deepEqual([width, height], [1, 1]);
  const pixel = (y * atlas.atlas.image.width + x) * 4;
  assert.equal(atlas.atlas.image.data[pixel], 188);
  texture.colorSpace = THREE.NoColorSpace; atlas.update();
  assert.equal(atlas.atlas.image.data[pixel], 128);
  texture.colorSpace = THREE.SRGBColorSpace; atlas.update();
  assert.equal(atlas.atlas.image.data[pixel], 188);
  texture.image.data.fill(255); texture.needsUpdate = true; atlas.update();
  assert.equal(atlas.atlas.image.data[pixel], 255);
  atlas.dispose(); material.dispose(); texture.dispose();
});

test('linear-filtered atlases record filter changes without rebuilding', () => {
  const texture = map(1, 1), material = new THREE.MeshBasicMaterial({ map: texture });
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  const atlas = createWaterMaterialAtlas([material]);
  assert.equal(atlas.records.image.data[11], 3);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  atlas.update();
  assert.equal(atlas.records.image.data[11], 0);
  material.alphaTest = 0.5;
  assert.throws(() => atlas.update(), /alpha testing changed/);
  atlas.dispose(); material.dispose(); texture.dispose();
});

test('fails explicitly when textures do not fit', () => {
  const texture = map(5, 1), material = new THREE.MeshBasicMaterial({ map: texture });
  assert.throws(() => createWaterMaterialAtlas([material], { maxSize: 4 }), /exceeds the atlas limit/);
  material.dispose(); texture.dispose();
});

test('refreshes atlas orientation when flipY changes without a texture version bump', () => {
  const texture = map(1, 2), material = new THREE.MeshBasicMaterial({ map: texture });
  texture.image.data.set([10, 0, 0, 255, 20, 0, 0, 255]);
  const atlas = createWaterMaterialAtlas([material]);
  assert.equal(atlas.atlas.image.data[0], 10);
  texture.flipY = true;
  atlas.update();
  assert.equal(atlas.atlas.image.data[0], 20);
  atlas.dispose(); material.dispose(); texture.dispose();
});
