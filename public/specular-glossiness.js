const EXTENSION = 'KHR_materials_pbrSpecularGlossiness';
const MAX_ROUGHNESS_TEXTURE_SIZE = 4096;

export function roughnessPixels(glossinessPixels, glossinessFactor) {
  const roughnessPixels = new Uint8Array(glossinessPixels.length);
  for (let index = 0; index < glossinessPixels.length; index += 4) {
    const roughness = Math.round((1 - glossinessPixels[index + 3] / 255 * glossinessFactor) * 255);
    roughnessPixels[index] = roughness;
    roughnessPixels[index + 1] = roughness;
    roughnessPixels[index + 2] = roughness;
    roughnessPixels[index + 3] = 255;
  }
  return roughnessPixels;
}

function createRoughnessMap(texture, glossinessFactor, THREE) {
  const image = texture.image;
  const sourceWidth = image?.width || image?.naturalWidth;
  const sourceHeight = image?.height || image?.naturalHeight;
  if (!sourceWidth || !sourceHeight) throw new Error('Specular-glossiness texture has no readable image');

  const scale = Math.min(1, MAX_ROUGHNESS_TEXTURE_SIZE / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  let canvas;
  if (typeof OffscreenCanvas === 'function') {
    canvas = new OffscreenCanvas(width, height);
  } else if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  } else {
    throw new Error('Canvas is unavailable for specular-glossiness conversion');
  }

  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Could not create a canvas for specular-glossiness conversion');
  context.drawImage(image, 0, 0, width, height);
  const pixels = roughnessPixels(context.getImageData(0, 0, width, height).data, glossinessFactor);
  const roughnessMap = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.channel = texture.channel;
  roughnessMap.wrapS = texture.wrapS;
  roughnessMap.wrapT = texture.wrapT;
  roughnessMap.magFilter = texture.magFilter;
  roughnessMap.minFilter = texture.minFilter;
  roughnessMap.anisotropy = texture.anisotropy;
  roughnessMap.flipY = texture.flipY;
  roughnessMap.generateMipmaps = texture.generateMipmaps;
  roughnessMap.offset.copy(texture.offset);
  roughnessMap.repeat.copy(texture.repeat);
  roughnessMap.center.copy(texture.center);
  roughnessMap.rotation = texture.rotation;
  roughnessMap.matrix.copy(texture.matrix);
  roughnessMap.matrixAutoUpdate = texture.matrixAutoUpdate;
  roughnessMap.needsUpdate = true;
  return roughnessMap;
}

export function registerSpecularGlossinessExtension(loader, THREE) {
  loader.register(parser => ({
    name: EXTENSION,

    getMaterialType(materialIndex) {
      return parser.json.materials?.[materialIndex]?.extensions?.[EXTENSION]
        ? THREE.MeshPhysicalMaterial
        : null;
    },

    async extendMaterialParams(materialIndex, materialParams) {
      const extension = parser.json.materials?.[materialIndex]?.extensions?.[EXTENSION];
      if (!extension) return;
      const diffuse = extension.diffuseFactor || [1, 1, 1, 1];
      const specular = extension.specularFactor || [1, 1, 1];
      const glossiness = extension.glossinessFactor ?? 1;
      const pending = [];

      materialParams.color = new THREE.Color().setRGB(diffuse[0], diffuse[1], diffuse[2], THREE.LinearSRGBColorSpace);
      materialParams.opacity = diffuse[3];
      materialParams.metalness = 0;
      materialParams.roughness = 1 - glossiness;
      materialParams.specularIntensity = 1;
      materialParams.specularColor = new THREE.Color().setRGB(specular[0], specular[1], specular[2], THREE.LinearSRGBColorSpace);

      if (extension.diffuseTexture) {
        pending.push(parser.assignTexture(materialParams, 'map', extension.diffuseTexture, THREE.SRGBColorSpace));
      }

      if (extension.specularGlossinessTexture) {
        pending.push(parser.assignTexture(materialParams, 'specularColorMap', extension.specularGlossinessTexture, THREE.SRGBColorSpace)
          .then(texture => {
            if (texture) materialParams.roughnessMap = createRoughnessMap(texture, glossiness, THREE);
          }));
      }

      await Promise.all(pending);
    },
  }));
}
