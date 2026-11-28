import { Fn, If, float, textureLevel, uniform, vec4 } from 'three/tsl';

/**
 * Base-colour and alpha sampling for captured Three materials. This does not
 * evaluate a material's lighting, node graph, normal map or post-processing;
 * those must be applied separately at the ray hit.
 *
 * A graph uses one sampler per distinct image. Refuse scenes beyond the
 * caller's sampler budget rather than silently drawing missing materials.
 */
export function createWaterMaterialSampler(materials, { maxTextures = 12, maxMaterials = 256 } = {}) {
  if (!Array.isArray(materials)) throw new TypeError('Water ray materials must be an array');
  if (!Number.isInteger(maxTextures) || maxTextures < 0 ||
      !Number.isInteger(maxMaterials) || maxMaterials < 0) throw new RangeError('Invalid material sampler limits');
  if (materials.length > maxMaterials) throw new RangeError(`Water rays need ${materials.length} materials, exceeding ${maxMaterials}`);
  const textures = new Set();
  const entries = materials.map((material, index) => {
    if (!material?.isMaterial || !material.color?.isColor) {
      throw new TypeError(`Water ray material ${index} has no base colour`);
    }
    for (const map of [material.map, material.alphaMap]) {
      if (!map) continue;
      if (!map.isTexture || map.isCubeTexture || map.isArrayTexture || map.isRenderTargetTexture || map.channel !== 0) {
        throw new Error(`Water ray material ${index} has an unsupported texture`);
      }
      textures.add(map);
    }
    if (![material.opacity, material.alphaTest].every(Number.isFinite)) {
      throw new RangeError(`Water ray material ${index} has invalid alpha settings`);
    }
    return { material, map: material.map, alphaMap: material.alphaMap, transparent: material.transparent,
      color: uniform(material.color), opacity: uniform(material.opacity, 'float'),
      alphaTest: uniform(material.alphaTest, 'float') };
  });
  if (textures.size > maxTextures) throw new RangeError(`Water rays need ${textures.size} textures, exceeding ${maxTextures}`);
  let disposed = false;
  const ensureLive = () => {
    if (disposed) throw new Error('The water material sampler has been disposed');
  };
  function sample(materialId, uv) {
    ensureLive();
    return Fn(() => {
      const result = vec4(0).toVar();
      entries.forEach((entry, index) => {
        If(materialId.equal(index), () => {
          let colour = vec4(entry.color, entry.opacity);
          if (entry.map) colour = colour.mul(textureLevel(entry.map, uv, 0).setUpdateMatrix(true));
          if (entry.alphaMap) {
            const alpha = textureLevel(entry.alphaMap, uv, 0).setUpdateMatrix(true).g;
            colour = vec4(colour.rgb, colour.a.mul(alpha));
          }
          result.assign(colour);
        });
      });
      return result;
    })();
  }
  function acceptHit(materialId, uv) {
    ensureLive();
    return Fn(() => {
      const accepted = float(0).toVar();
      entries.forEach((entry, index) => {
        If(materialId.equal(index), () => {
          let alpha = entry.opacity;
          if (entry.map) alpha = alpha.mul(textureLevel(entry.map, uv, 0).setUpdateMatrix(true).a);
          if (entry.alphaMap) alpha = alpha.mul(textureLevel(entry.alphaMap, uv, 0).setUpdateMatrix(true).g);
          accepted.assign(entry.alphaTest.lessThanEqual(0).or(alpha.greaterThan(entry.alphaTest)).select(1, 0));
        });
      });
      return accepted.greaterThan(0);
    })();
  }
  function coverage(materialId, alpha) {
    ensureLive();
    return Fn(() => {
      const result = float(0).toVar();
      entries.forEach((entry, index) => {
        If(materialId.equal(index), () => result.assign(entry.transparent ? alpha.clamp(0, 1) : float(1)));
      });
      return result;
    })();
  }
  return {
    sample, acceptHit, coverage, textureCount: textures.size, materialCount: entries.length,
    update() {
      ensureLive();
      for (const entry of entries) {
        if (entry.material.map !== entry.map || entry.material.alphaMap !== entry.alphaMap ||
            entry.material.transparent !== entry.transparent) {
          throw new Error('Water ray material structure changed; rebuild the sampler');
        }
        entry.color.value = entry.material.color;
        entry.opacity.value = entry.material.opacity;
        entry.alphaTest.value = entry.material.alphaTest;
      }
    },
    dispose() { disposed = true; },
  };
}
