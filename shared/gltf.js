import { readBBModel, bbmodelToGltf } from './bbmodel.js';
import { modelBounds } from './model-bounds.js';
const decoder = new TextDecoder();
const BASE64_CHUNK_BYTES = 48 * 1024; // Multiple of three so only the final encoded chunk pads.
const BASE64_DECODE_CHARS = 64 * 1024; // Multiple of four so each decoded chunk aligns to a quartet.
function check(condition, message) {
  if (!condition) throw new Error(message);
}
export function decodeDataURI(src) {
  const comma = src.indexOf(',');
  const payload = src.slice(comma + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  const bytes = new Uint8Array(Math.floor(payload.length * 3 / 4) - padding);
  let written = 0;
  for (let offset = 0; offset < payload.length; offset += BASE64_DECODE_CHARS) {
    const binary = atob(payload.slice(offset, offset + BASE64_DECODE_CHARS));
    for (let index = 0; index < binary.length; index++) bytes[written++] = binary.charCodeAt(index);
  }
  check(written === bytes.length, 'Invalid base64 data URI');
  return bytes;
}
export function dataURI(bytes, type) {
  let encoded = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_CHUNK_BYTES, bytes.length);
    let binary = '';
    for (let cursor = offset; cursor < end; cursor += 8192)
      binary += String.fromCharCode(...bytes.subarray(cursor, Math.min(cursor + 8192, end)));
    encoded += btoa(binary);
  }
  return `data:${type};base64,${encoded}`;
}
export function readModel(bytes, format) {
  if (format === 'gltf') return { json: JSON.parse(decoder.decode(bytes)) };
  check(bytes.length >= 20, 'Truncated GLB header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check(view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2 && view.getUint32(8, true) === bytes.length, 'Invalid GLB 2.0 header');
  let offset = 12, json, binary;
  while (offset < bytes.length) {
    check(offset + 8 <= bytes.length, 'Truncated GLB chunk');
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    check(length % 4 === 0 && offset + 8 + length <= bytes.length, 'Invalid GLB chunk length');
    const chunk = bytes.subarray(offset + 8, offset + 8 + length);
    if (offset === 12) check(type === 0x4e4f534a, 'GLB must start with a JSON chunk');
    if (type === 0x4e4f534a) { check(!json, 'Duplicate GLB JSON chunk'); json = JSON.parse(decoder.decode(chunk)); }
    if (type === 0x004e4942) { check(!binary, 'Duplicate GLB BIN chunk'); binary = chunk; }
    offset += 8 + length;
  }
  check(json, 'GLB JSON is missing');
  return { json, binary };
}

/**
 * The bytes of one glTF buffer.
 *
 * A GLB keeps its geometry in the binary chunk, but a `.gltf` carries it as a `data:` URI and may
 * split a document over several buffers. A reader that assumes the single GLB chunk therefore
 * reads nothing at all for an embedded `.gltf` — the collider, the terrain surface and the
 * thumbnail all go through here so every model the importer accepts can be read back.
 */
export function modelBufferBytes(json, binary, index = 0) {
  const buffer = json?.buffers?.[index];
  if (!buffer) throw new Error(`Model buffer ${index} is missing`);
  if (typeof buffer.uri === 'string') {
    if (!buffer.uri.startsWith('data:')) throw new Error(`Model buffer ${index} is not embedded`);
    return decodeDataURI(buffer.uri);
  }
  // Only the buffer without a URI may be the GLB chunk, and the GLB reader stores it as index 0.
  if (index === 0 && binary) return binary;
  throw new Error(`Model buffer ${index} has no data`);
}

const accessorTypes = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
};
function readComponent(view, offset, type) {
  switch (type) {
    case 5120: return view.getInt8(offset);
    case 5121: return view.getUint8(offset);
    case 5122: return view.getInt16(offset, true);
    case 5123: return view.getUint16(offset, true);
    case 5125: return view.getUint32(offset, true);
    case 5126: return view.getFloat32(offset, true);
    default: throw new Error(`Unsupported model component type ${type}`);
  }
}

/** Scalar/vector accessor values, including interleaving, sparse overrides and normalization. */
/**
 * Ceilings for what one model may declare.
 *
 * A single accessor of fifty million elements and half a gigabyte of declared geometry are far past
 * anything an editor should draw — they are here so a corrupt or hostile file is refused with a
 * sentence instead of a crash, not to decide which real assets are allowed in.
 */
const MAX_ACCESSOR_COUNT = 50 * 1000 * 1000;
const MAX_ACCESSOR_BYTES = 512 * 1024 * 1024;

export function modelAccessor(json, binary, index, buffers = new Map()) {
  const record = json.accessors?.[index];
  if (!record) throw new Error(`Model accessor ${index} is missing`);
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[record.type];
  const Type = accessorTypes[record.componentType];
  if (!components || !Type) throw new Error(`Model accessor ${index} has an unsupported type`);
  const viewData = index => {
    const view = json.bufferViews?.[index];
    if (!view) throw new Error(`Model accessor references missing buffer view ${index}`);
    const bufferIndex = view.buffer ?? 0;
    if (!buffers.has(bufferIndex)) buffers.set(bufferIndex, modelBufferBytes(json, binary, bufferIndex));
    const bytes = buffers.get(bufferIndex);
    return { view, data: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  };
  const values = new Type(record.count * components);
  const elementSize = components * Type.BYTES_PER_ELEMENT;
  if (record.bufferView !== undefined) {
    const { view, data } = viewData(record.bufferView);
    const start = (view.byteOffset || 0) + (record.byteOffset || 0);
    const stride = view.byteStride || elementSize;
    for (let element = 0; element < record.count; element++)
      for (let component = 0; component < components; component++)
        values[element * components + component] = readComponent(data,
          start + element * stride + component * Type.BYTES_PER_ELEMENT, record.componentType);
  }
  if (record.sparse) {
    const { count, indices, values: replacements } = record.sparse;
    const source = viewData(indices.bufferView), replacement = viewData(replacements.bufferView);
    const indexType = accessorTypes[indices.componentType];
    if (![5121, 5123, 5125].includes(indices.componentType)) throw new Error('Invalid sparse model index type');
    let previous = -1;
    for (let element = 0; element < count; element++) {
      const target = readComponent(source.data, (source.view.byteOffset || 0) + (indices.byteOffset || 0) +
        element * indexType.BYTES_PER_ELEMENT, indices.componentType);
      check(target > previous && target < record.count, 'Sparse model indices must increase within the accessor');
      previous = target;
      for (let component = 0; component < components; component++)
        values[target * components + component] = readComponent(replacement.data,
          (replacement.view.byteOffset || 0) + (replacements.byteOffset || 0) +
          element * elementSize + component * Type.BYTES_PER_ELEMENT, record.componentType);
    }
  }
  if (record.normalized) {
    const maximum = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[record.componentType];
    check(maximum, 'Invalid normalized model component type');
    return { values: Float32Array.from(values, value => Math.max(-1, value / maximum)), components, count: record.count };
  }
  return { values, components, count: record.count };
}

/** Expand each supported surface topology into the triangle list used by collision and thumbnails. */
export function modelTriangleIndices(mode = 4, source) {
  if (mode === 4) return source;
  const triangles = [];
  if (mode !== 5 && mode !== 6) return triangles;
  for (let index = 2; index < source.length; index++) {
    if (mode === 6) triangles.push(source[0], source[index - 1], source[index]);
    else if (index % 2) triangles.push(source[index - 1], source[index - 2], source[index]);
    else triangles.push(source[index - 2], source[index - 1], source[index]);
  }
  return triangles;
}

const unsupported = new Set(['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu']);
const supported = new Set(['KHR_materials_unlit', 'KHR_texture_transform', 'KHR_materials_clearcoat',
  'KHR_materials_pbrSpecularGlossiness', 'KHR_materials_emissive_strength', 'KHR_materials_ior', 'KHR_materials_specular', 'KHR_materials_sheen',
  'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_iridescence', 'KHR_materials_anisotropy',
  'KHR_materials_dispersion', 'KHR_mesh_quantization', 'KHR_lights_punctual', 'EXT_texture_webp', 'EXT_mesh_gpu_instancing']);
export function validateModelDocument(json, binaryLength = 0) {
  check(json?.asset?.version === '2.0', 'Only glTF 2.0 is supported');
  for (const extension of json.extensionsRequired || []) {
    check(!unsupported.has(extension), `${extension} needs an external decoder; export an uncompressed GLB/glTF`);
    check(supported.has(extension), `Required extension ${extension} is not supported`);
  }
  for (const extension of json.extensionsUsed || []) check(!unsupported.has(extension), `${extension} requires an unsupported decoder`);
  const limits = { nodes: 10000, meshes: 2000, accessors: 20000, materials: 2000, animations: 256, skins: 512, images: 256, buffers: 256, bufferViews: 20000, textures: 512, scenes: 256 };
  for (const [key, max] of Object.entries(limits)) if (json[key] !== undefined) check(Array.isArray(json[key]) && json[key].length <= max, `Model ${key} exceeds limit ${max}`);
  // Every index inside the document must point at something, or the renderer, the
  // collider and the thumbnail code all crash on a file that validation said was fine.
  if (json.scene !== undefined) check(Number.isInteger(json.scene) && json.scenes?.[json.scene], 'Model scene index is out of range');
  // A scene's root list is where the loader starts, so an index that points past the node array
  // crashed the renderer instead of being reported as the broken file it is.
  for (const scene of json.scenes || [])
    for (const root of scene?.nodes || []) check(Number.isInteger(root) && json.nodes?.[root], 'Model scene references an invalid node');
  for (const node of json.nodes || []) {
    if (node.mesh !== undefined) check(Number.isInteger(node.mesh) && json.meshes?.[node.mesh], 'Model node references an invalid mesh');
    if (node.skin !== undefined) check(Number.isInteger(node.skin) && json.skins?.[node.skin], 'Model node references an invalid skin');
  }
  for (const mesh of json.meshes || []) for (const primitive of mesh.primitives || []) {
    for (const accessorIndex of Object.values(primitive.attributes || {}))
      check(Number.isInteger(accessorIndex) && json.accessors?.[accessorIndex], 'Model primitive references an invalid accessor');
    if (primitive.indices !== undefined) check(Number.isInteger(primitive.indices) && json.accessors?.[primitive.indices], 'Model primitive indices are out of range');
    if (primitive.material !== undefined) check(Number.isInteger(primitive.material) && json.materials?.[primitive.material], 'Model primitive material is out of range');
    for (const target of primitive.targets || []) for (const accessorIndex of Object.values(target || {}))
      check(Number.isInteger(accessorIndex) && json.accessors?.[accessorIndex], 'Model morph target references an invalid accessor');
  }
  for (const texture of json.textures || []) {
    if (texture.source !== undefined)
      check(Number.isInteger(texture.source) && json.images?.[texture.source], 'Model texture references an invalid image');
    if (texture.sampler !== undefined)
      check(Number.isInteger(texture.sampler) && json.samplers?.[texture.sampler], 'Model texture sampler is out of range');
  }
  for (const skin of json.skins || []) {
    for (const joint of skin.joints || [])
      check(Number.isInteger(joint) && json.nodes?.[joint], 'Model skin references an invalid node');
    if (skin.inverseBindMatrices !== undefined)
      check(Number.isInteger(skin.inverseBindMatrices) && json.accessors?.[skin.inverseBindMatrices],
        'Model skin references an invalid accessor');
  }
  for (const [index, buffer] of (json.buffers || []).entries()) {
    check(Number.isSafeInteger(buffer.byteLength) && buffer.byteLength >= 0, 'Invalid model buffer size');
    if (buffer.uri) {
      check(/^data:application\/(octet-stream|gltf-buffer);base64,[A-Za-z0-9+/]+={0,2}$/.test(buffer.uri), 'Model buffers must be embedded data, not network URLs');
      check(decodeDataURI(buffer.uri).length >= buffer.byteLength, 'Model buffer data is truncated');
    }
    else check(index === 0 && binaryLength >= buffer.byteLength, 'Missing GLB binary data');
  }
  for (const view of json.bufferViews || []) {
    const buffer = json.buffers?.[view.buffer];
    check(buffer && Number.isSafeInteger(view.byteLength) && view.byteLength >= 0 &&
      Number.isSafeInteger(view.byteOffset || 0) && (view.byteOffset || 0) >= 0 &&
      (view.byteOffset || 0) + view.byteLength <= buffer.byteLength, 'Model buffer view is out of bounds');
  }
  for (const image of json.images || []) {
    if (image.uri) check(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.uri), 'Model textures must be embedded PNG/JPEG/WebP');
    else check(json.bufferViews?.[image.bufferView] && ['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType), 'Invalid embedded model image');
  }
  let declaredBytes = 0;
  for (const accessor of json.accessors || []) {
    check(Number.isSafeInteger(accessor.count) && accessor.count >= 0 && accessor.count <= MAX_ACCESSOR_COUNT, 'Invalid model accessor count');
    const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }[accessor.type];
    const bytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[accessor.componentType];
    check(components && bytes, 'Invalid model accessor type');
    if (accessor.bufferView !== undefined) {
      const view = json.bufferViews?.[accessor.bufferView], offset = accessor.byteOffset || 0;
      check(view && Number.isSafeInteger(offset) && offset >= 0, 'Invalid accessor buffer view or offset');
      const elementSize = accessor.type.startsWith('MAT') ? Number(accessor.type.at(-1)) * Math.ceil(Number(accessor.type.at(-1)) * bytes / 4) * 4 : components * bytes;
      const stride = view.byteStride ?? elementSize;
      check(Number.isInteger(stride) && stride >= elementSize && stride <= 252, 'Invalid accessor byte stride');
      check(offset + (accessor.count ? (accessor.count - 1) * stride + elementSize : 0) <= view.byteLength, 'Model accessor is out of bounds');
      declaredBytes += accessor.count * components * bytes;
    }
  }
  // What matters is the memory the file asks the loader to allocate, not how many vertices it
  // happens to be split into: a scanned chapel is 10.8 million accessor entries in 120 accessors
  // and only 77 MB, and the old eight-million *count* budget refused it and three other real scenes
  // in `Projects/AssetLib` outright. Every accessor is bounds-checked against its own buffer view,
  // so this is a sanity ceiling on declared size, not the thing that protects the renderer — the
  // texture budget and the level's memory do that.
  check(declaredBytes <= MAX_ACCESSOR_BYTES, 'Model accessor budget exceeded');
  const active = new Set(), done = new Set();
  function visit(index, depth = 0) {
    check(depth <= 256, 'Model hierarchy exceeds 256 levels');
    check(Number.isInteger(index) && json.nodes?.[index], 'Model references an invalid node');
    check(!active.has(index), 'Model node hierarchy contains a cycle');
    if (done.has(index)) return;
    active.add(index);
    for (const child of json.nodes[index].children || []) visit(child, depth + 1);
    active.delete(index); done.add(index);
  }
  (json.nodes || []).forEach((node, index) => visit(index));
  for (const animation of json.animations || []) {
    check(Array.isArray(animation.channels) && animation.channels.length <= 10000, 'Invalid animation channels');
    for (const channel of animation.channels) {
      const sampler = animation.samplers?.[channel.sampler];
      check(sampler && json.accessors?.[sampler.input] && json.accessors?.[sampler.output], 'Animation references an invalid sampler or accessor');
      if (channel.target?.node !== undefined) check(json.nodes?.[channel.target.node], 'Animation targets an invalid node');
    }
  }
  return json;
}

export function modelMetadata(json) {
  const names = new Set();
  return {
    modelBounds: modelBounds(json),
    animations: (json.animations || []).map((clip, index) => {
      // glTF puts no length on a clip name, while a project record is capped at 200 characters;
      // the cap is the project's, so a legal name is shortened instead of failing the import.
      // A taken name is re-suffixed with a counter that always advances: deriving the candidate
      // from the previous candidate could regenerate the same taken name for ever.
      let name = String(clip.name || `animation_${index}`).slice(0, 200);
      if (names.has(name)) {
        const base = name.slice(0, 190);
        for (let suffix = index; ; suffix += 1) {
          const tail = `_${suffix}`;
          name = base.slice(0, 200 - tail.length) + tail;
          if (!names.has(name)) break;
        }
      }
      check(name.length <= 200, 'Animation clip name exceeds 200 characters');
      names.add(name); clip.name = name;
      return name;
    }),
    nodes: json.nodes?.length || 0, meshes: json.meshes?.length || 0, skins: json.skins?.length || 0,
  };
}

export function encodeGLB(json, binary) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(jsonBytes.length / 4) * 4;
  const binaryLength = binary ? Math.ceil(binary.length / 4) * 4 : 0;
  const result = new Uint8Array(12 + 8 + jsonLength + (binary ? 8 + binaryLength : 0));
  const view = new DataView(result.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, result.length, true);
  view.setUint32(12, jsonLength, true); view.setUint32(16, 0x4e4f534a, true);
  result.fill(32, 20, 20 + jsonLength); result.set(jsonBytes, 20);
  if (binary) {
    view.setUint32(20 + jsonLength, binaryLength, true); view.setUint32(24 + jsonLength, 0x004e4942, true);
    result.set(binary, 28 + jsonLength);
  }
  return result;
}

/**
 * A standalone GLB holding one mesh, which is what a generated collision mesh is.
 *
 * Positions are model-space floats and indices are 32-bit, so a simplified collider of any size
 * fits without a second code path. The bounds go into the accessor because the rest of the engine
 * measures a model by them (`modelBounds`, `collisionSize`) and a document without them is invalid.
 */
export function meshGLB({ positions, indices }) {
  if (!positions?.length || !indices?.length || indices.length % 3)
    throw new Error('A collision mesh needs a position array and whole triangles');
  const vertex = new Float32Array(positions);
  const order = new Uint32Array(indices);
  const binary = new Uint8Array(vertex.byteLength + order.byteLength);
  binary.set(new Uint8Array(vertex.buffer), 0);
  binary.set(new Uint8Array(order.buffer), vertex.byteLength);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < vertex.length; at += 3) for (let axis = 0; axis < 3; axis++) {
    min[axis] = Math.min(min[axis], vertex[at + axis]);
    max[axis] = Math.max(max[axis], vertex[at + axis]);
  }
  return encodeGLB({
    asset: { version: '2.0', generator: 'OpenDLE collision mesh' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertex.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5125, count: order.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: vertex.byteLength },
      { buffer: 0, byteOffset: vertex.byteLength, byteLength: order.byteLength },
    ],
    buffers: [{ byteLength: binary.byteLength }],
  }, binary);
}

export async function bundleModel(file, files, id) {
  if (/\.bbmodel$/i.test(file.name)) return bundleBlockbench(file, id);
  const format = file.name.toLowerCase().endsWith('.glb') ? 'glb' : 'gltf';
  let bytes = new Uint8Array(await file.arrayBuffer());
  const { json, binary } = readModel(bytes, format);
  const warnings = [];
  if (format === 'gltf') {
    const entries = files.map(item => [(item.webkitRelativePath || item.name).replaceAll('\\', '/'), item]);
    const lookup = new Map(entries);
    // Exporters write `Textures/Skin.png` while the pack ships `textures/skin.png`; every other
    // name the importer resolves ignores case, so these dependencies do too. An exact spelling
    // still wins, so two files differing only in case stay distinguishable.
    const folded = new Map(entries.map(([path, item]) => [path.toLowerCase(), [path, item]]));
    const sourcePath = (file.webkitRelativePath || file.name).replaceAll('\\', '/');
    const directory = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
    for (const resource of [...(json.buffers || []), ...(json.images || [])]) {
      if (!resource.uri || resource.uri.startsWith('data:')) continue;
      check(!/^(https?:|file:|\/|\\)/i.test(resource.uri), 'External model network/file URLs are not allowed');
      const decoded = decodeURIComponent(resource.uri).replaceAll('\\', '/');
      check(!decoded.split('/').includes('..'), 'Parent paths are not allowed in model resources');
      const uri = decoded.split('/').filter(part => part && part !== '.').join('/');
      const key = directory + uri;
      const exact = lookup.has(key) ? [key, lookup.get(key)] : folded.get(key.toLowerCase());
      const wanted = key.toLowerCase();
      const matches = exact ? [exact]
        : entries.filter(([path]) => path.toLowerCase() === wanted || path.toLowerCase().endsWith(`/${wanted}`));
      check(matches.length === 1, `Select the exact dependency ${uri} with the .gltf (or use embedded GLB)`);
      const dependency = matches[0][1];
      const type = (json.images || []).includes(resource)
        ? /\.png$/i.test(uri) ? 'image/png' : /\.jpe?g$/i.test(uri) ? 'image/jpeg' : /\.webp$/i.test(uri) ? 'image/webp' : ''
        : 'application/octet-stream';
      check(type, 'Model textures must be PNG/JPEG/WebP');
      resource.uri = dataURI(new Uint8Array(await dependency.arrayBuffer()), type);
    }
  }
  validateModelDocument(json, binary?.length);
  const animationNames = (json.animations || []).map(clip => clip.name);
  const metadata = modelMetadata(json);
  const animationsChanged = (json.animations || []).some((clip, index) => clip.name !== animationNames[index]);
  if ((json.extensionsUsed || []).some(extension => unsupported.has(extension))) throw new Error('Compressed model extensions are not supported; export uncompressed GLB/glTF');
  if ((json.extensionsUsed || []).some(extension => !supported.has(extension))) warnings.push('Optional glTF extensions may not be supported by the renderer.');
  if (format === 'gltf') bytes = new TextEncoder().encode(JSON.stringify(json));
  else if (animationsChanged) {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const jsonLength = view.getUint32(12, true);
    if (jsonBytes.length <= jsonLength) {
      bytes.fill(0x20, 20, 20 + jsonLength);
      bytes.set(jsonBytes, 20);
    } else bytes = encodeGLB(json, binary);
  }
  return { asset: { id, name: file.name.slice(0, 100), kind: 'model', format, src: dataURI(bytes, format === 'glb' ? 'model/gltf-binary' : 'model/gltf+json'), ...metadata }, warnings };
}

// Blockbench projects are converted to a self-contained GLB so the renderer only
// ever sees the glTF path it already supports.
async function bundleBlockbench(file, id) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { json, binary, warnings } = bbmodelToGltf(readBBModel(bytes));
  validateModelDocument(json, binary.length);
  const metadata = modelMetadata(json);
  const glb = encodeGLB(json, binary);
  if (!metadata.animations.length) warnings.push('This Blockbench model has no animations.');
  return { asset: { id, name: file.name.slice(0, 100), kind: 'model', format: 'glb', src: dataURI(glb, 'model/gltf-binary'), ...metadata }, warnings };
}
