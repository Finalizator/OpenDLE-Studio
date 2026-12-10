import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasSource, resamplePixels, fitModelTextures } from '../shared/model-texture-fit.js';

// A derived roughness map — what a specular-glossiness material gets — is a typed-array image.
// `drawImage` threw on it, and the throw took the whole 3D preview down.
test('a typed-array image is not a canvas source, and a picture is', () => {
  class FakeImage { constructor(width, height) { this.width = this.naturalWidth = width; this.height = this.naturalHeight = height; } }
  globalThis.HTMLImageElement = FakeImage;
  try {
    assert.equal(canvasSource(new FakeImage(64, 64)), true);
    assert.equal(canvasSource({ data: new Uint8Array(16), width: 2, height: 2 }), false);
    assert.equal(canvasSource(null), false);
    assert.equal(canvasSource({}), false);
  } finally { delete globalThis.HTMLImageElement; }
});

test('a typed-array image is resampled to the smaller size without a canvas', () => {
  const width = 4, height = 4;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      data[at] = x * 16; data[at + 1] = y * 16; data[at + 2] = 7; data[at + 3] = 255;
    }
  }
  const half = resamplePixels({ data, width, height }, 2, 2);
  assert.equal(half.width, 2);
  assert.equal(half.height, 2);
  assert.equal(half.data.length, 2 * 2 * 4);
  // Nearest source pixel of each quadrant: (1,1), (3,1), (1,3), (3,3).
  assert.deepEqual([...half.data], [
    16, 16, 7, 255, 48, 16, 7, 255,
    16, 48, 7, 255, 48, 48, 7, 255,
  ]);
});

test('an image the resampler cannot read is left to the caller, never thrown at it', () => {
  assert.equal(resamplePixels({ data: new Uint8Array(9), width: 2, height: 2 }, 1, 1), null, 'a channel count that cannot be read');
  assert.equal(resamplePixels({ data: new Float32Array(16), width: 2, height: 2 }, 1, 1), null, 'float pixels are not bytes');
  assert.equal(resamplePixels({ width: 2, height: 2 }, 1, 1), null);
  assert.equal(resamplePixels({ data: new Uint8Array(16), width: 2, height: 2 }, 0, 1), null);
  assert.equal(resamplePixels(null, 1, 1), null);
});

test('an RGB texture without alpha keeps its three channels', () => {
  const data = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
  const fitted = resamplePixels({ data, width: 2, height: 2 }, 1, 1);
  assert.equal(fitted.data.length, 3);
  // Nearest source pixel of the only output pixel is the bottom-right one.
  assert.deepEqual([...fitted.data], [100, 110, 120]);
});

// The whole failure, at the level it happened: a scene carrying a specular-glossiness roughness
// map, told to fit its textures. Before this, the drawImage threw and the 3D view refused the level.
const fakeScene = material => ({
  traverse(visit) { visit({ material }); },
});

test('fitting a scene with a typed-array texture shrinks its pixels instead of throwing', () => {
  const glossiness = new Uint8Array(64 * 64 * 4).fill(200);
  const roughness = { isTexture: true, needsUpdate: false, image: { data: glossiness, width: 64, height: 64 } };
  const scene = fakeScene({ roughnessMap: roughness });
  assert.doesNotThrow(() => fitModelTextures(scene, { scale: 0.5 }));
  assert.equal(roughness.image.width, 32);
  assert.equal(roughness.image.height, 32);
  assert.equal(roughness.image.data.length, 32 * 32 * 4);
  assert.equal(roughness.needsUpdate, true, 'the smaller pixels are uploaded');
  assert.equal(roughness.image.data[0], 200, 'the derived map keeps its values');
});

test('a texture that cannot be read is left exactly as it was', () => {
  const roughness = { isTexture: true, needsUpdate: false, image: { data: new Float32Array(16), width: 2, height: 2 } };
  const texture = { isTexture: true, needsUpdate: false, image: { width: 4, height: 4 } };
  const scene = fakeScene({ roughnessMap: roughness, map: texture });
  assert.doesNotThrow(() => fitModelTextures(scene, { scale: 0.5 }));
  assert.equal(roughness.image.width, 2, 'the unreadable one is untouched');
  assert.equal(roughness.needsUpdate, false);
  assert.equal(texture.image.width, 4);
});

test('a picture is drawn through the canvas it is given', () => {
  // A real <img> reports its size twice: `width`/`height` and the intrinsic `naturalWidth`.
  class FakeImage { constructor(width, height) { this.width = width; this.height = height;
    this.naturalWidth = width; this.naturalHeight = height; } }
  globalThis.HTMLImageElement = FakeImage;
  try {
    const draws = [];
    const canvas = (width, height) => ({ width, height, dataset: {}, getContext: () => ({
      imageSmoothingQuality: '', drawImage: (image, x, y, w, h) => draws.push([image.naturalWidth, w, h]) }) });
    const texture = { isTexture: true, needsUpdate: false, image: new FakeImage(128, 64) };
    fitModelTextures(fakeScene({ map: texture }), { scale: 0.25, canvas });
    assert.deepEqual(draws, [[128, 32, 16]]);
    assert.equal(texture.image.width, 32);
    assert.equal(texture.image.dataset.fittedFrom, '128x64');
    assert.equal(texture.needsUpdate, true);
  } finally { delete globalThis.HTMLImageElement; }
});

test('fitting updates every texture sharing a bitmap before closing it', () => {
  class Bitmap {
    constructor() { this.width = 8; this.height = 8; this.closed = false; }
    close() { this.closed = true; }
  }
  globalThis.ImageBitmap = Bitmap;
  try {
    const image = new Bitmap();
    const map = { isTexture: true, image }, emissiveMap = { isTexture: true, image };
    const canvas = (width, height) => ({ width, height, dataset: {}, getContext: () => ({ drawImage() {} }) });
    fitModelTextures(fakeScene({ map, emissiveMap }), { scale: .5, canvas });
    assert.equal(image.closed, true);
    assert.equal(map.image, emissiveMap.image);
    assert.equal(map.image.width, 4);
    assert.equal(map.needsUpdate, true);
    assert.equal(emissiveMap.needsUpdate, true);
  } finally { delete globalThis.ImageBitmap; }
});

test('fitting updates every texture sharing typed-array pixels', () => {
  const image = { data: new Uint8Array(64), width: 4, height: 4 };
  const map = { isTexture: true, image }, other = { isTexture: true, image };
  fitModelTextures(fakeScene({ map, other }), { scale: .5 });
  assert.equal(map.image, other.image);
  assert.equal(map.image.width, 2);
  assert.equal(map.needsUpdate, true);
  assert.equal(other.needsUpdate, true);
});

test('a blended model material that is whole writes depth, and a truly see-through one keeps blending', async () => {
  const { settleModelMaterials, BLEND_CUTOFF } = await import('../shared/model-materials.js');
  const body = { transparent: true, depthWrite: false, opacity: 1, alphaTest: 0, transmission: 1 };
  const glass = { transparent: true, depthWrite: false, opacity: .3, alphaTest: 0 };
  const paint = { transparent: false, depthWrite: true, opacity: 1, alphaTest: 0 };
  const nodes = [{ material: body }, { material: [glass, paint] }];
  settleModelMaterials({ traverse: visit => nodes.forEach(visit) });
  assert.deepEqual([body.depthWrite, body.alphaTest, body.transmission, body.transparent], [true, BLEND_CUTOFF, 0, true]);
  assert.deepEqual([glass.depthWrite, glass.alphaTest], [false, 0]);
  assert.equal(paint.needsUpdate, undefined);
});
