import * as THREE from 'three/webgpu';
import { Break, Fn, If, Loop, cross, dot, float, floor, int, ivec2, max, min, normalize, select, textureLoad, vec2, vec4 } from 'three/tsl';

/**
 * Upload a packed scene from buildWaterRayScene. The caller owns and must dispose
 * the returned textures; the shader graph reads them without interpolation.
 */
export function createWaterRayTextures(scene, { width = 1024, maxTextureSize = 4096 } = {}) {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(maxTextureSize) || width > maxTextureSize) {
    throw new RangeError('Invalid water ray texture dimensions');
  }
  function upload(data) {
    const height = Math.max(1, Math.ceil(data.length / 4 / width));
    if (height > maxTextureSize) throw new RangeError('Water ray scene exceeds the maximum texture size');
    const storage = new Float32Array(width * height * 4);
    storage.set(data);
    const result = new THREE.DataTexture(storage, width, height, THREE.RGBAFormat, THREE.FloatType);
    result.minFilter = result.magFilter = THREE.NearestFilter;
    result.needsUpdate = true;
    return result;
  }
  const nodes = upload(scene.nodeData);
  let triangles;
  try { triangles = upload(scene.triangleData); }
  catch (error) { nodes.dispose(); throw error; }
  let disposed = false;
  return { nodes, triangles, width, nodeCount: scene.nodeCount, leafSize: scene.leafSize,
    update(next) {
      if (disposed) throw new Error('The water ray textures have been disposed');
      if (next.nodeCount !== scene.nodeCount || next.leafSize !== scene.leafSize ||
          next.nodeData.length !== scene.nodeData.length || next.triangleData.length !== scene.triangleData.length) {
        throw new Error('Water ray scene topology changed; create new textures and shader graph');
      }
      nodes.image.data.set(next.nodeData);
      triangles.image.data.set(next.triangleData);
      nodes.needsUpdate = true;
      triangles.needsUpdate = true;
    },
    dispose() { if (!disposed) { disposed = true; nodes.dispose(); triangles.dispose(); } } };
}

/**
 * Closest two-sided triangle intersection as (ray distance, u, v, material).
 * A miss has an identifier of -1 and distance `far`. Direction need not be normalized.
 * `acceptHit(material, uv)` can reject alpha-tested texels before finding the
 * closest hit; without it all triangles are treated as opaque. Set
 * `outputTriangleIndex` to return the packed triangle index instead of its
 * material. With `outputBarycentric`, return barycentric coordinates in place
 * of UVs; both can then be read by waterRayTriangleNode.
 */
export function traceWaterRayNode(scene, origin, direction, near, far,
  { acceptHit = null, outputTriangleIndex = false, outputBarycentric = false } = {}) {
  if (acceptHit !== null && typeof acceptHit !== 'function') throw new TypeError('acceptHit must be a function');
  if (typeof outputTriangleIndex !== 'boolean') throw new TypeError('outputTriangleIndex must be a boolean');
  if (typeof outputBarycentric !== 'boolean' || (outputBarycentric && !outputTriangleIndex)) {
    throw new TypeError('Barycentric output requires a triangle index');
  }
  if (!scene.nodeCount) return vec4(far, 0, 0, -1);
  const load = (map, index) => {
    const offset = float(index);
    return textureLoad(map, ivec2(int(offset.mod(scene.width)), int(floor(offset.div(scene.width)))));
  };
  const trace = Fn(() => {
    const nodeIndex = int(0).toVar();
    const closest = float(far).toVar(), hitUV = vec2(0).toVar(), hitMaterial = float(-1).toVar();
    Loop(scene.nodeCount, () => {
      If(nodeIndex.greaterThanEqual(scene.nodeCount), () => { Break(); });
      If(nodeIndex.lessThan(scene.nodeCount), () => {
        const node = load(scene.nodes, nodeIndex.mul(3));
        const bounds = load(scene.nodes, nodeIndex.mul(3).add(1));
        const escape = load(scene.nodes, nodeIndex.mul(3).add(2));
        const entry = float(near).toVar(), exit = closest.toVar(), outside = float(0).toVar();
        for (const axis of ['x', 'y', 'z']) {
          const zero = direction[axis].equal(0);
          const divisor = select(zero, float(1), direction[axis]);
          const a = node[axis].sub(origin[axis]).div(divisor);
          const b = bounds[axis].sub(origin[axis]).div(divisor);
          entry.assign(max(entry, select(zero, float(near), min(a, b))));
          exit.assign(min(exit, select(zero, closest, max(a, b))));
          outside.addAssign(select(zero.and(origin[axis].lessThan(node[axis]).or(origin[axis].greaterThan(bounds[axis]))), 1, 0));
        }
        If(exit.lessThan(entry).or(outside.greaterThan(0)), () => {
          nodeIndex.assign(int(escape.x));
        }).Else(() => {
          Loop(scene.leafSize, ({ i }) => {
            If(float(i).lessThan(bounds.w), () => {
              const triangleIndex = int(node.w).add(i);
              const a = load(scene.triangles, triangleIndex.mul(5));
              const b = load(scene.triangles, triangleIndex.mul(5).add(1));
              const c = load(scene.triangles, triangleIndex.mul(5).add(2));
              const uv = load(scene.triangles, triangleIndex.mul(5).add(3));
              const sides = load(scene.triangles, triangleIndex.mul(5).add(4));
              const e1 = b.xyz.sub(a.xyz), e2 = c.xyz.sub(a.xyz), p = cross(direction, e2);
              const det = dot(e1, p), inverse = float(1).div(select(det.equal(0), float(1), det));
              const s = origin.sub(a.xyz), u = dot(s, p).mul(inverse);
              const q = cross(s, e1), v = dot(direction, q).mul(inverse);
              const distance = dot(e2, q).mul(inverse);
              const valid = det.notEqual(0).and(u.greaterThanEqual(0)).and(v.greaterThanEqual(0))
                .and(u.add(v).lessThanEqual(1)).and(distance.greaterThanEqual(near)).and(distance.lessThan(closest))
                .and(sides.x.equal(0).or(sides.x.mul(det).greaterThan(0)));
              If(valid, () => {
                const candidateUV = vec2(a.w, b.w).mul(float(1).sub(u).sub(v)).add(uv.xy.mul(u)).add(uv.zw.mul(v));
                const save = () => {
                  closest.assign(distance);
                  hitUV.assign(outputBarycentric ? vec2(u, v) : candidateUV);
                  hitMaterial.assign(outputTriangleIndex ? float(triangleIndex) : c.w);
                };
                if (acceptHit) If(acceptHit(c.w, candidateUV), save);
                else save();
              });
            });
          });
          nodeIndex.addAssign(1);
        });
      });
    });
    return vec4(closest, hitUV, hitMaterial);
  });
  return trace();
}

/** Material, geometric normal, UV and light of a valid packed triangle index. */
export function waterRayTriangleNode(scene, index, barycentric = vec2(0)) {
  const load = offset => {
    const texel = float(index).mul(5).add(offset);
    return textureLoad(scene.triangles, ivec2(int(texel.mod(scene.width)), int(floor(texel.div(scene.width)))));
  };
  const a = load(0), b = load(1), c = load(2), uv = load(3), data = load(4);
  const u = barycentric.x, v = barycentric.y, w = float(1).sub(u).sub(v);
  return { material: c.w, normal: normalize(cross(b.xyz.sub(a.xyz), c.xyz.sub(a.xyz))),
    uv: vec2(a.w, b.w).mul(w).add(uv.xy.mul(u)).add(uv.zw.mul(v)),
    light: data.y.mul(w).add(data.z.mul(u)).add(data.w.mul(v)) };
}
