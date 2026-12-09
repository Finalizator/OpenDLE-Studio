// Collision from a model's own faces.
//
// An imported .bbmodel is a mesh and nothing else, so a wall of one used to be something the
// player walked through. A ramp showed the same gap from the other side: the mesh was drawn and
// a shape nobody could see was collided. Reading the triangles back out of the model closes it —
// what is drawn is what is hit — and it means a ramp cut in Blockbench and one built by the ramp
// tool are collided by the same code.
import { modelAccessor, modelTriangleIndices, readModel } from './gltf.js';
import { modelPayload, modelPayloadKey, onModelPayloadRelease } from './model-payload.js';

function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** Column-major 4x4 from a node's matrix or its TRS. */
function nodeMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix.slice();
  const [tx, ty, tz] = node.translation || [0, 0, 0];
  const [x, y, z, w] = node.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale || [1, 1, 1];
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
    2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
    2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function multiply(a, b) {
  const out = new Array(16);
  for (let column = 0; column < 4; column++)
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let index = 0; index < 4; index++) sum += a[index * 4 + row] * b[column * 4 + index];
      out[column * 4 + row] = sum;
    }
  return out;
}

/**
 * Appends one transformed vertex.
 *
 * A scanned scene has millions of them, and building a `[x, y, z]` array per vertex to push was
 * hundreds of megabytes of garbage per call — the collection of which is what the big model spent
 * its time on.
 */
function append(matrix, x, y, z, out) {
  out.push(
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  );
}

/**
 * A model's triangles, in model units, with every node transform applied.
 *
 * The renderer puts a `.bbmodel`'s groups and pivots in the node tree, so a collider built from
 * raw accessor data would sit somewhere else entirely; applying the node matrices is what makes
 * the two agree.
 */
export function modelTriangles(json, binary) {
  const positions = [], indices = [];
  const buffers = new Map();
  const visit = (index, parent) => {
    const node = (json.nodes || [])[index];
    if (!node) return;
    const matrix = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      for (const primitive of json.meshes[node.mesh].primitives || []) {
        if (primitive.mode !== undefined && ![4, 5, 6].includes(primitive.mode)) continue;
        const position = primitive.attributes?.POSITION;
        if (position === undefined) continue;
        const read = modelAccessor(json, binary, position, buffers);
        if (read.components < 3) continue;
        const base = positions.length / 3;
        for (let element = 0; element < read.values.length / read.components; element++) {
          append(matrix, read.values[element * read.components],
            read.values[element * read.components + 1], read.values[element * read.components + 2], positions);
        }
        const source = primitive.indices === undefined ? Array.from({ length: read.count }, (_, index) => index)
          : modelAccessor(json, binary, primitive.indices, buffers).values;
        for (const value of modelTriangleIndices(primitive.mode, source)) indices.push(base + value);
      }
    }
    for (const child of node.children || []) visit(child, matrix);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  for (const node of scene?.nodes || (json.nodes || []).map((_, index) => index)) visit(node, identity());
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

/**
 * Models whose triangles are already read, by the asset they came from.
 *
 * Reading a model back is a decode of its whole payload plus a pass over every face, so it is worth
 * keeping: a layout asks for the same model's bounds, its generated collider asks again, and the
 * play runtime asks a third time. Six are kept — enough for the few models a level places, small
 * enough that a campaign does not hold every scan it ever opened.
 */
const triangleCache = new Map();
const TRIANGLE_CACHE_LIMIT = 6;
// A model held by reference keeps its triangles only as long as its bytes: the village's are tens
// of megabytes the idle editor never reads.
onModelPayloadRelease(key => triangleCache.delete(key));

/** The triangles of a model asset, cached by its source so a rebuild does not reparse it. */
export function modelAssetTriangles(asset, cache) {
  if (!asset || asset.kind !== 'model') return null;
  const key = modelPayloadKey(asset);
  if (cache?.has(key)) return cache.get(key);
  if (typeof key === 'string' && triangleCache.has(key)) return triangleCache.get(key);
  // A model held by reference whose bytes have not arrived yet: nothing to measure, and nothing
  // cached, so the next call once they are here reads the real faces.
  const bytes = modelPayload(asset);
  if (!bytes) return null;
  const { json, binary } = readModel(bytes, asset.format);
  const triangles = modelTriangles(json, binary || new Uint8Array());
  cache?.set(key, triangles);
  if (typeof key === 'string') {
    triangleCache.set(key, triangles);
    while (triangleCache.size > TRIANGLE_CACHE_LIMIT) triangleCache.delete(triangleCache.keys().next().value);
  }
  return triangles;
}
