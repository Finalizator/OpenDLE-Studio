import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { PNG } from 'pngjs';
import { measureAssetForward, modelBounds } from '../shared/model-forward.js';
import { bundleModel, dataURI, decodeDataURI, encodeGLB, modelMetadata, readModel, validateModelDocument } from '../shared/gltf.js';
import { modelAssetTriangles, modelTriangles } from '../shared/model-geometry.js';
import { createProject, validateProject } from '../shared/project.js';
import { createPixiEditorBridge } from '../server/pixieditor.js';
import { LIMITS } from '../shared/limits.js';
import { textureDefinitionsFromText } from '../shared/doom-assets.js';

// Browser modules address shared code from the server root, which Node cannot resolve.
const rootUrl = new URL('../', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/shared/')) return { url: new URL(`.${specifier}`, rootUrl).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { captureModelPreview } = await import('../public/model-thumbnail.js');

function glbDocument(overrides = {}) {
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ type: 'VEC3', componentType: 5126, count: 3, min: [0, 0, 0], max: [1, 1, 1], bufferView: 0 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
    ...overrides,
  };
}

// One-mesh GLB whose single box runs long on X, so a correct measurement is 0 degrees.
function boxGlb({ half = [1.5, 0.5, 0.5], name = 'truck.glb' } = {}) {
  const json = glbDocument({
    accessors: [{ type: 'VEC3', componentType: 5126, count: 8, min: half.map(value => -value), max: half, bufferView: 0 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 96 }],
    buffers: [{ byteLength: 96 }],
  });
  const bytes = encodeGLB(json, new Uint8Array(96));
  return { src: dataURI(bytes, 'model/gltf-binary'), name };
}

test('asset 01: a MODELDEF-converted OBJ model is measured from its format, not its file name', () => {
  const { src } = boxGlb();
  // `importModelDefs` stores the model as `format: 'glb'` with the OBJ name still on it.
  const objNamed = { id: 'asset_model_truck', kind: 'model', name: 'truck.obj', format: 'glb', src };
  assert.equal(measureAssetForward(objNamed), 0, 'an OBJ-named GLB still reports its forward axis');
  // The same bytes under a .glb name must keep agreeing.
  assert.equal(measureAssetForward({ ...objNamed, name: 'truck.glb' }), 0);
});

test('asset 02: model validation rejects dangling references into the document arrays', () => {
  const cases = [
    ['node.mesh', { nodes: [{ mesh: 99 }] }, /mesh/i],
    ['scene index', { scene: 5 }, /scene/i],
    ['POSITION accessor', { meshes: [{ primitives: [{ attributes: { POSITION: 99 } }] }] }, /accessor/i],
    ['indices accessor', { meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 99 }] }] }, /indices/i],
    ['material index', { meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 99 }] }] }, /material/i],
  ];
  for (const [label, overrides, pattern] of cases) {
    const glb = encodeGLB(glbDocument(overrides), new Uint8Array(36));
    const { json, binary } = readModel(glb, 'glb');
    assert.throws(() => validateModelDocument(json, binary?.length), pattern, `${label} must be rejected`);
  }
  // A well-formed document still validates.
  const ok = encodeGLB(glbDocument(), new Uint8Array(36));
  assert.doesNotThrow(() => validateModelDocument(readModel(ok, 'glb').json, 36));
});

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('asset 03: PixiEditor reload enforces the same image budget as open', () => {
  const directory = mkdtempSync(join(tmpdir(), 'opendle-asset-ds-'));
  try {
    const bridge = createPixiEditorBridge({ directory, exists: () => true });
    const asset = { id: 'asset_x_1', name: 'tex', kind: 'texture', src: 'data:image/png;base64,AAAA' };
    mkdirSync(join(directory, 'project'), { recursive: true });
    const path = bridge.fileFor('project', asset);
    // A normal export comes back unchanged.
    writeFileSync(path, ONE_PIXEL_PNG);
    assert.match(bridge.reload('project', asset).src, /^data:image\/png;base64,/);
    // An export larger than the project's image budget must be refused, exactly as open refuses it.
    const oversized = Buffer.alloc(LIMITS.imageBytes + 100);
    ONE_PIXEL_PNG.copy(oversized, 0, 0, 8);
    oversized.write('IHDR', 12); oversized.writeUInt32BE(1, 16); oversized.writeUInt32BE(1, 20);
    writeFileSync(path, oversized);
    assert.throws(() => bridge.reload('project', asset), /too large|budget/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// A GLB whose texture is packed into the binary via bufferView + mimeType, the way
// glTF exporters embed images instead of a data URI.
function texturedGlb() {
  const png = new PNG({ width: 2, height: 2 });
  for (let index = 0; index < 4; index++) { png.data[index * 4] = 255; png.data[index * 4 + 3] = 255; }
  const pngBytes = new Uint8Array(PNG.sync.write(png));
  const position = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
  const positionBytes = new Uint8Array(position.buffer), uvBytes = new Uint8Array(uv.buffer);
  const binary = new Uint8Array(positionBytes.length + uvBytes.length + pngBytes.length);
  binary.set(positionBytes, 0); binary.set(uvBytes, positionBytes.length); binary.set(pngBytes, positionBytes.length + uvBytes.length);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 2, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.length },
      { buffer: 0, byteOffset: positionBytes.length, byteLength: uvBytes.length },
      { buffer: 0, byteOffset: positionBytes.length + uvBytes.length, byteLength: pngBytes.length },
    ],
    buffers: [{ byteLength: binary.length }],
  };
  const glb = encodeGLB(json, binary);
  return { id: 'textured', kind: 'model', name: 'textured.glb', format: 'glb', src: dataURI(glb, 'model/gltf-binary') };
}

function thumbnailStubs() {
  class FakeCanvas {
    constructor() { this.width = 0; this.height = 0; this.pixels = null; }
    getContext() {
      const canvas = this;
      return {
        drawImage(bitmap) { canvas.width = bitmap.width; canvas.height = bitmap.height; canvas.pixels = Uint8ClampedArray.from(bitmap.data); },
        getImageData: (x, y, width, height) => ({ width, height, data: canvas.pixels || new Uint8ClampedArray(width * height * 4) }),
        createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData(image) { canvas.width = image.width; canvas.height = image.height; canvas.pixels = Uint8ClampedArray.from(image.data); },
      };
    }
    toDataURL() {
      const png = new PNG({ width: this.width, height: this.height });
      png.data = Buffer.from(this.pixels);
      return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
    }
  }
  const previous = { document: globalThis.document, createImageBitmap: globalThis.createImageBitmap, fetch: globalThis.fetch };
  globalThis.document = { createElement: () => new FakeCanvas() };
  globalThis.createImageBitmap = async blob => {
    const png = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
    return { width: png.width, height: png.height, data: png.data, close() {} };
  };
  globalThis.fetch = async uri => ({ blob: async () => ({ arrayBuffer: async () => Buffer.from(uri.split(',')[1], 'base64') }) });
  return () => {
    globalThis.document = previous.document;
    globalThis.createImageBitmap = previous.createImageBitmap;
    globalThis.fetch = previous.fetch;
  };
}

test('asset 04: model thumbnails read textures packed in the GLB binary, not only data URIs', async () => {
  const restore = thumbnailStubs();
  try {
    const preview = await captureModelPreview(texturedGlb());
    assert.ok(preview, 'a preview is produced');
    const png = PNG.sync.read(Buffer.from(preview.split(',')[1], 'base64'));
    let red = 0, green = 0, covered = 0;
    for (let index = 0; index < png.width * png.height; index++) {
      if (png.data[index * 4 + 3] < 128) continue;
      covered += 1;
      red += png.data[index * 4]; green += png.data[index * 4 + 1];
    }
    assert.ok(covered > 0, 'the textured triangle covers the frame');
    assert.ok(red / covered > green / covered + 20, 'the red texture colours the preview instead of the grey fallback');
  } finally {
    restore();
  }
});

test('asset 05: model thumbnails honour interleaved buffer views instead of reading garbage positions', async () => {
  const restore = thumbnailStubs();
  try {
    // One buffer view interleaves POSITION and TEXCOORD_0 at a 20-byte stride, the
    // layout glTF optimisers produce; the collider already reads it correctly.
    const png = new PNG({ width: 2, height: 2 });
    for (let index = 0; index < 4; index++) { png.data[index * 4] = 255; png.data[index * 4 + 3] = 255; }
    const texture = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
    const vertices = new Float32Array([0, 0, 0, 0, 0, 2, 0, 0, 1, 0, 0, 2, 0, 0, 1]);
    const binary = new Uint8Array(vertices.buffer);
    const json = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true }],
      textures: [{ source: 0 }], images: [{ uri: texture }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] },
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC2', byteOffset: 12 },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binary.length, byteStride: 20 }],
      buffers: [{ byteLength: binary.length }],
    };
    const glb = encodeGLB(json, binary);
    const asset = { id: 'interleaved', kind: 'model', name: 'interleaved.glb', format: 'glb', src: dataURI(glb, 'model/gltf-binary') };
    const preview = await captureModelPreview(asset);
    assert.ok(preview, 'a preview is produced');
    const out = PNG.sync.read(Buffer.from(preview.split(',')[1], 'base64'));
    let covered = 0;
    for (let index = 0; index < out.width * out.height; index++) if (out.data[index * 4 + 3] >= 128) covered += 1;
    assert.ok(covered > 0, 'the interleaved triangle covers the frame');
  } finally {
    restore();
  }
});

test('asset 06: TEXTURES keeps every patch when a patch option block adds its own braces', () => {
  const text = [
    'Texture "WOOD1", 128, 128',
    '{',
    '  Patch "PLANK1", 0, 0',
    '  {',
    '    FlipX',
    '  }',
    '  Patch "PLANK2", 64, 0',
    '}',
  ].join('\n');
  const [definition] = textureDefinitionsFromText(text);
  assert.deepEqual(definition.patches.map(patch => patch.name), ['PLANK1', 'PLANK2'],
    'the patch after a braced option block must not be dropped');
  assert.equal(definition.patches[1].x, 64);
});

/** A self-contained `.gltf`: geometry in a base64 `data:` buffer, the way Blender exports one file. */
function embeddedGltf({ secondBuffer = false } = {}) {
  const positions = new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 3]);
  const indices = new Uint16Array([0, 1, 2]);
  const positionBytes = new Uint8Array(positions.buffer), indexBytes = new Uint8Array(indices.buffer);
  const bufferIndex = secondBuffer ? 1 : 0;
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Tri' }],
    buffers: secondBuffer
      ? [{ byteLength: 4, uri: dataURI(new Uint8Array(4), 'application/octet-stream') },
        { byteLength: positionBytes.length + indexBytes.length,
          uri: dataURI(new Uint8Array([...positionBytes, ...indexBytes]), 'application/octet-stream') }]
      : [{ byteLength: positionBytes.length + indexBytes.length,
        uri: dataURI(new Uint8Array([...positionBytes, ...indexBytes]), 'application/octet-stream') }],
    bufferViews: [
      { buffer: bufferIndex, byteOffset: 0, byteLength: positionBytes.length },
      { buffer: bufferIndex, byteOffset: positionBytes.length, byteLength: indexBytes.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [4, 0, 3] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  return { id: 'asset_tri', kind: 'model', name: 'tri.gltf', format: 'gltf', animations: [],
    src: dataURI(bytes, 'model/gltf+json') };
}

test('asset 07: an embedded .gltf model is read from its own buffers, so it has collidable triangles', () => {
  for (const secondBuffer of [false, true]) {
    const asset = embeddedGltf({ secondBuffer });
    // The importer accepts this document, so the collider and the terrain surface must read it.
    const project = createProject();
    project.assets = [...(project.assets || []), asset];
    validateProject(project);
    const triangles = modelAssetTriangles(asset, new Map());
    assert.equal(triangles.positions.length, 9, `three vertices, buffer ${secondBuffer ? 1 : 0}`);
    assert.deepEqual(Array.from(triangles.positions), [0, 0, 0, 4, 0, 0, 4, 0, 3]);
    assert.deepEqual(Array.from(triangles.indices), [0, 1, 2]);
  }
});

test('asset 08: a legal glTF animation name is capped, not used to reject the model', () => {
  // glTF puts no length on a name; the project record does. Rejecting the whole model because one
  // clip name is long (or because two clips share the longest allowed name) loses the model.
  const clip = name => ({ name, channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
    samplers: [{ input: 1, output: 2, interpolation: 'LINEAR' }] });
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const binary = new Uint8Array(Math.ceil(positions.byteLength / 4) * 4 + 16);
  binary.set(new Uint8Array(positions.buffer), 0);
  new DataView(binary.buffer).setFloat32(Math.ceil(positions.byteLength / 4) * 4, 0, true);
  const timing = Math.ceil(positions.byteLength / 4) * 4;
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: timing, byteLength: 4 },
      { buffer: 0, byteOffset: timing + 4, byteLength: 12 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 1, type: 'SCALAR', min: [0], max: [0] },
      { bufferView: 2, componentType: 5126, count: 1, type: 'VEC3' },
    ],
    animations: [clip('b'.repeat(201)), clip('a'.repeat(200)), clip('a'.repeat(200))],
  };
  validateModelDocument(json, binary.length);
  const names = modelMetadata(json).animations;
  assert.deepEqual(names.map(name => name.length), [200, 200, 192], 'long names are shortened and deduplicated');
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(json.animations.map(entry => entry.name), names, 'the document carries the names the asset records');
});

test('asset 09: model validation refuses dangling indices into skins and samplers', () => {
  // A skin joint and a texture sampler are node and sampler indices like any other: validation
  // promises every index in the document points at something, or the renderer throws while
  // loading a model the project said was valid.
  const document = () => ({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, skin: 0 }, { name: 'Joint' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0, sampler: 0 }], samplers: [{}],
    images: [{ uri: 'data:image/png;base64,iVBORw0KGgo=' }],
    skins: [{ joints: [1] }],
    buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }],
  });
  assert.doesNotThrow(() => validateModelDocument(document(), 36), 'the valid neighbour still validates');
  const danglingJoint = document();
  danglingJoint.skins[0].joints = [7];
  assert.throws(() => validateModelDocument(danglingJoint, 36), /skin/i);
  const danglingBinding = document();
  danglingBinding.skins[0].inverseBindMatrices = 9;
  assert.throws(() => validateModelDocument(danglingBinding, 36), /skin/i);
  const danglingSampler = document();
  danglingSampler.textures[0].sampler = 4;
  assert.throws(() => validateModelDocument(danglingSampler, 36), /sampler/i);
});

test('asset 10: colliding long clip names terminate and bundle into a valid asset', async () => {
  // Two clips may legitimately share the longest allowed name, and a third may already carry the
  // suffix a dedupe would generate. Deriving each candidate from the previous one regenerated the
  // same taken name for ever, hanging the import instead of finishing it.
  const L = 'L';
  const names = [L.repeat(200), `${L.repeat(190)}_2`, L.repeat(200)];
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const timing = Math.ceil(positions.byteLength / 4) * 4;
  const binary = new Uint8Array(timing + 16);
  binary.set(new Uint8Array(positions.buffer), 0);
  new DataView(binary.buffer).setFloat32(timing, 0, true);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: timing, byteLength: 4 },
      { buffer: 0, byteOffset: timing + 4, byteLength: 12 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 1, type: 'SCALAR', min: [0], max: [0] },
      { bufferView: 2, componentType: 5126, count: 1, type: 'VEC3' },
    ],
    animations: names.map(name => ({ name,
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
      samplers: [{ input: 1, output: 2, interpolation: 'LINEAR' }] })),
  };
  const glb = encodeGLB(json, binary);
  const result = await bundleModel(new File([glb], 'names.glb'), [], 'asset_names');
  assert.equal(result.asset.animations.length, 3);
  assert.ok(result.asset.animations.every(name => name.length <= 200));
  assert.equal(new Set(result.asset.animations).size, 3, `unique names, got ${result.asset.animations.map(n => n.length)}`);
  // The bundled asset is storable: its recorded clip names are the document's.
  const project = createProject();
  project.assets = [...(project.assets || []), result.asset];
  validateProject(project);
});
