import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { PNG } from 'pngjs';
import { createProject, validateProject } from '../shared/project.js';
import { bundleModel, dataURI, decodeDataURI, encodeGLB } from '../shared/gltf.js';
import { modelFixture } from './fixtures/model.js';

// Browser modules address shared code from the server root, which Node cannot resolve.
const rootUrl = new URL('../', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/shared/')) return { url: new URL(`.${specifier}`, rootUrl).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { captureModelPreview, modelPreviewAllowed, MAX_MODEL_PREVIEW_SOURCE_CHARS } = await import('../public/model-thumbnail.js');

// Minimal Canvas2D stand-in: the thumbnail renderer only needs image pixels in and
// a PNG out, so a real browser is not required to check it.
class FakeCanvas {
  constructor() { this.width = 0; this.height = 0; this.pixels = null; }
  getContext() {
    const canvas = this;
    return {
      drawImage(bitmap) {
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        canvas.pixels = Uint8ClampedArray.from(bitmap.data);
      },
      getImageData: (x, y, width, height) => ({ width, height, data: canvas.pixels || new Uint8ClampedArray(width * height * 4) }),
      createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData(image) {
        canvas.width = image.width; canvas.height = image.height;
        canvas.pixels = Uint8ClampedArray.from(image.data);
      },
    };
  }
  toDataURL() {
    if (!this.pixels) return 'data:image/png;base64,';
    const png = new PNG({ width: this.width, height: this.height });
    png.data = Buffer.from(this.pixels);
    return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
  }
}

async function withBrowserStubs(fn) {
  const previous = { document: globalThis.document, createImageBitmap: globalThis.createImageBitmap, fetch: globalThis.fetch };
  globalThis.document = { createElement: () => new FakeCanvas() };
  globalThis.createImageBitmap = async blob => {
    const png = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
    return { width: png.width, height: png.height, data: png.data, close() {} };
  };
  globalThis.fetch = async uri => ({ blob: async () => ({ arrayBuffer: async () => Buffer.from(uri.split(',')[1], 'base64') }) });
  try { return await fn(); }
  finally {
    globalThis.document = previous.document;
    globalThis.createImageBitmap = previous.createImageBitmap;
    globalThis.fetch = previous.fetch;
  }
}

async function blockbenchAsset(name = 'biplane1') {
  const bytes = new TextEncoder().encode(readFileSync(new URL(`../Projects/AssetLib/${name}.bbmodel`, import.meta.url), 'utf8'));
  const file = { name: `${name}.bbmodel`, size: bytes.length, type: '', arrayBuffer: async () => bytes.buffer };
  const { asset } = await bundleModel(file, [file], 'asset_thumbnail');
  return asset;
}

test('a model asset gets a snapshot preview the library can show', async () => {
  const asset = await blockbenchAsset();
  await withBrowserStubs(async () => {
    const preview = await captureModelPreview(asset);
    assert.ok(preview, 'a preview is produced');
    assert.ok(preview.startsWith('data:image/png;base64,'));
    const png = PNG.sync.read(Buffer.from(preview.split(',')[1], 'base64'));
    assert.deepEqual([png.width, png.height], [128, 128]);
    let covered = 0, sum = 0;
    for (let index = 0; index < png.width * png.height; index++) {
      if (png.data[index * 4 + 3] < 128) continue;
      covered += 1;
      sum += (png.data[index * 4] + png.data[index * 4 + 1] + png.data[index * 4 + 2]) / 3;
    }
    assert.ok(covered > 0.05 * png.width * png.height, `the model covers the frame (${covered} pixels)`);
    assert.ok(sum / covered > 10, 'pixels carry the texture colours instead of black');
    // The preview is a normal optional asset field.
    const project = createProject();
    project.assets = [{ ...asset, preview }];
    validateProject(project);
    project.assets = [{ ...asset, preview: 'javascript:alert(1)' }];
    assert.throws(() => validateProject(project), /preview must be an embedded PNG/);
  });
});

test('a broken model source yields no preview instead of throwing', async () => {
  await withBrowserStubs(async () => {
    assert.equal(await captureModelPreview({ src: 'data:model/gltf-binary;base64,AAAA', format: 'glb' }), null);
  });
});

test('large model imports skip only the optional thumbnail pass', async () => {
  const src = `data:model/gltf-binary;base64,${'A'.repeat(MAX_MODEL_PREVIEW_SOURCE_CHARS)}`;
  assert.equal(modelPreviewAllowed({ src }), false);
  assert.equal(await captureModelPreview({ src, format: 'glb' }), null);
});

test('data URI encoding preserves bytes across base64 chunk boundaries', () => {
  for (const length of [0, 1, 2, 3, 49151, 49152, 49153, 100000]) {
    const original = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 255);
    assert.deepEqual(decodeDataURI(dataURI(original, 'application/octet-stream')), original);
  }
});

test('bundling a GLB keeps the original binary without allocating a re-encoded copy', async () => {
  const original = encodeGLB({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0, nodes: [] }, new Uint8Array([1, 2, 3, 4]));
  const file = new File([original], 'preserve.glb');
  const { asset } = await bundleModel(file, [file], 'preserve_asset');
  assert.deepEqual(decodeDataURI(asset.src), original);
});

test('embedded glTF geometry and buffer-view images both appear in its library thumbnail', async () => {
  for (const inBuffer of [false, true]) {
      const json = modelFixture().gltf;
      const image = new PNG({ width: 2, height: 2 });
      for (let pixel = 0; pixel < 4; pixel++) image.data.set([20, 180, 60, 255], pixel * 4);
      const bytes = PNG.sync.write(image);
      if (inBuffer) {
        json.buffers.push({ uri: dataURI(bytes, 'application/octet-stream'), byteLength: bytes.length });
        json.images = [{ bufferView: json.bufferViews.length, mimeType: 'image/png' }];
        json.bufferViews.push({ buffer: 1, byteOffset: 0, byteLength: bytes.length });
      } else json.images = [{ uri: dataURI(bytes, 'image/png') }];
      json.textures = [{ source: 0 }];
      Object.assign(json.materials[0].pbrMetallicRoughness, { baseColorTexture: { index: 0 }, baseColorFactor: [1, 1, 1, 1] });
      const file = new File([JSON.stringify(json)], 'embedded.gltf');
      const { asset } = await bundleModel(file, [file], 'embedded_thumbnail');
      const project = createProject(); project.assets = [asset]; validateProject(project);
      await withBrowserStubs(async () => {
        const preview = await captureModelPreview(asset);
        assert.ok(preview, 'a valid glTF produces a thumbnail, not a silently empty preview');
        const png = PNG.sync.read(Buffer.from(preview.split(',')[1], 'base64'));
        let covered = 0, green = 0;
        for (let pixel = 0; pixel < png.width * png.height; pixel++) {
          const offset = pixel * 4;
          if (!png.data[offset + 3]) continue;
          covered++;
          if (png.data[offset + 1] > png.data[offset] * 2 && png.data[offset + 1] > png.data[offset + 2] * 2) green++;
        }
        assert.ok(covered > 100 && green > covered * .9, 'the thumbnail reads its green texture from the referenced buffer');
      });
  }
});

test('legacy specular-glossiness diffuse factors appear in the model thumbnail', async () => {
  const json = modelFixture().gltf;
  json.extensionsUsed = ['KHR_materials_pbrSpecularGlossiness'];
  json.extensionsRequired = ['KHR_materials_pbrSpecularGlossiness'];
  json.materials[0].extensions = {
    KHR_materials_pbrSpecularGlossiness: { diffuseFactor: [.1, 1, .1, 1] },
  };
  delete json.materials[0].pbrMetallicRoughness;
  const preview = await previewDocument(json);
  assert.ok(preview, 'a required specular-glossiness model produces a thumbnail');
  const png = PNG.sync.read(Buffer.from(preview.split(',')[1], 'base64'));
  let covered = 0, green = 0;
  for (let pixel = 0; pixel < png.width * png.height; pixel++) {
    const offset = pixel * 4;
    if (!png.data[offset + 3]) continue;
    covered++;
    if (png.data[offset + 1] > png.data[offset] * 2 && png.data[offset + 1] > png.data[offset + 2] * 2) green++;
  }
  assert.ok(covered > 0 && green > covered * .9, 'the thumbnail uses the extension diffuse factor');
});

async function previewDocument(json) {
  const file = new File([JSON.stringify(json)], 'surface.gltf');
  const { asset } = await bundleModel(file, [file], 'surface');
  const project = createProject(); project.assets = [asset]; validateProject(project);
  return withBrowserStubs(() => captureModelPreview(asset));
}

test('normalized texture coordinates sample the same pixels as floating point coordinates', async () => {
  const previews = [];
  for (const normalized of [false, true]) {
    const json = modelFixture().gltf;
    const coordinates = normalized ? new Uint16Array(6).fill(16384) : new Float32Array(6).fill(16384 / 65535);
    const bytes = new Uint8Array(coordinates.buffer);
    json.buffers.push({ uri: dataURI(bytes, 'application/octet-stream'), byteLength: bytes.length });
    json.bufferViews.push({ buffer: 1, byteLength: bytes.length });
    json.accessors[1] = {
      bufferView: json.bufferViews.length - 1, type: 'VEC2', count: 3,
      componentType: normalized ? 5123 : 5126, normalized,
    };
    const image = new PNG({ width: 2, height: 2 });
    for (let pixel = 0; pixel < 4; pixel++) image.data.set(pixel ? [220, 10, 10, 255] : [10, 220, 10, 255], pixel * 4);
    json.images = [{ uri: dataURI(PNG.sync.write(image), 'image/png') }];
    json.textures = [{ source: 0 }];
    Object.assign(json.materials[0].pbrMetallicRoughness, {
      baseColorTexture: { index: 0 }, baseColorFactor: [1, 1, 1, 1],
    });
    previews.push(await previewDocument(json));
  }
  assert.ok(previews[0]);
  assert.equal(previews[1], previews[0], 'normalized UVs must not clamp every sample to the last texel');
});

test('sparse position accessors preserve the complete visible library thumbnail', async () => {
  const json = modelFixture().gltf;
  const expected = await previewDocument(json);
  const positionView = json.accessors[0].bufferView;
  const bytes = new Uint8Array([0, 1, 2]);
  json.buffers.push({ uri: dataURI(bytes, 'application/octet-stream'), byteLength: bytes.length });
  json.bufferViews.push({ buffer: 1, byteLength: bytes.length });
  delete json.accessors[0].bufferView;
  json.accessors[0].sparse = {
    count: 3, indices: { bufferView: json.bufferViews.length - 1, componentType: 5121 },
    values: { bufferView: positionView },
  };
  assert.ok(expected);
  assert.equal(await previewDocument(json), expected, 'sparse geometry must not disappear from the library');
});

test('triangle-strip and triangle-fan thumbnails match their triangle-list equivalents', async () => {
  for (const mode of [5, 6]) {
    const positions = mode === 5 ? [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0] : [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
    const json = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      buffers: [], bufferViews: [{ buffer: 0, byteLength: 48 }],
      accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 4, min: [0, 0, 0], max: [1, 1, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode }] }],
    };
    const bytes = new Uint8Array(new Float32Array(positions).buffer);
    json.buffers = [{ uri: dataURI(bytes, 'application/octet-stream'), byteLength: bytes.length }];
    const actual = await previewDocument(json);
    const order = mode === 5 ? [0, 1, 2, 2, 1, 3] : [0, 1, 2, 0, 2, 3];
    const expanded = new Uint8Array(new Float32Array(order.flatMap(index => positions.slice(index * 3, index * 3 + 3))).buffer);
    json.buffers = [{ uri: dataURI(expanded, 'application/octet-stream'), byteLength: expanded.length }];
    json.bufferViews[0].byteLength = expanded.length;
    json.accessors[0].count = 6;
    json.meshes[0].primitives[0].mode = 4;
    assert.ok(actual);
    assert.equal(actual, await previewDocument(json), `mode ${mode} must draw every face, not just its first triangle`);
  }
});

test('a material-only model thumbnail preserves its authored base colour', async () => {
  const preview = await previewDocument(modelFixture().gltf);
  assert.ok(preview);
  const png = PNG.sync.read(Buffer.from(preview.split(',')[1], 'base64'));
  let covered = 0, red = 0;
  for (let pixel = 0; pixel < png.width * png.height; pixel++) {
    const offset = pixel * 4;
    if (!png.data[offset + 3]) continue;
    covered++;
    if (png.data[offset] > png.data[offset + 1] * 2 && png.data[offset] > png.data[offset + 2] * 2) red++;
  }
  assert.ok(covered > 100 && red > covered * .9, 'the red PBR material must not become the unrelated grey fallback');
});
