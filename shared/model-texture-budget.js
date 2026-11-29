/**
 * How much decoded texture memory one model brings into the 3D view.
 *
 * The limits protect the editor from an enormous export: a 4096 texture per image, and 64 million
 * decoded pixels across every model in the level — enough for four 4096 textures, which is what a
 * normal game model exports, and far below what a careless one does. Only **model** textures count — a level's own
 * walls, flats and sprites are already accounted for by their own loader, and counting them here
 * made the editor refuse a perfectly ordinary model once a big map was open, with a message about
 * "model textures" that the user could do nothing about.
 */
export const MODEL_TEXTURE_LIMITS = Object.freeze({ maxSize: 4096, maxPixels: 64 * 1024 * 1024 });

/**
 * The size a model texture is drawn at: never larger than the per-image limit, and never stretched.
 *
 * A model exported at 8192 is refused by nothing else in the pipeline — the drawing code would take
 * it — but a single 8192 RGBA texture is 256 MB of video memory, and a Blockbench user cannot always
 * re-export at half the size. Fitting it is kinder than refusing the whole model.
 */
export function fittedTextureSize(width, height, maxSize = MODEL_TEXTURE_LIMITS.maxSize) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  if (width <= maxSize && height <= maxSize) return { width: Math.round(width), height: Math.round(height), scaled: false };
  const scale = maxSize / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scaled: true };
}

/** Every distinct image a scene's materials sample. */
export function modelImages(scene) {
  const images = new Set();
  scene?.traverse?.(node => {
    const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
    for (const material of list) {
      for (const value of Object.values(material || {})) {
        if (value?.isTexture && value.image) images.add(value.image);
      }
    }
  });
  return images;
}

/**
 * Adds one model's images to a running total and refuses an oversized one.
 *
 * `seen` and `pixels` are carried by the caller across models, so two models that share an image
 * pay for it once. Returns the updated totals.
 */
export function measureModelTextures(scene, { seen = new Set(), pixels = 0, name = 'Model' } = {},
  { maxSize = MODEL_TEXTURE_LIMITS.maxSize, maxPixels = MODEL_TEXTURE_LIMITS.maxPixels } = {}) {
  if (!(seen instanceof Set)) throw new TypeError('Model texture accounting needs a seen-images set');
  if (!Number.isFinite(pixels) || pixels < 0) throw new RangeError('Model texture accounting needs a pixel total');
  let total = pixels;
  for (const image of modelImages(scene)) {
    if (seen.has(image)) continue;
    seen.add(image);
    const width = Number(image.width), height = Number(image.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      throw new Error(`Model ${name} has a texture with no readable size`);
    }
    total += width * height;
    if (width > maxSize || height > maxSize) {
      throw new Error(`Model ${name} has a ${width}x${height} texture; a model texture may be at most ${maxSize}x${maxSize}. `
        + 'Export it smaller, or point the model at an engine texture.');
    }
    if (total > maxPixels) {
      throw new Error(`Model ${name} pushes the level's model textures to ${(total / 1048576).toFixed(1)} million pixels; `
        + `the limit is ${(maxPixels / 1048576).toFixed(0)} million. Export the biggest model textures smaller.`);
    }
  }
  return { seen, pixels: total };
}
