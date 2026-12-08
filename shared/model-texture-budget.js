/**
 * How much decoded texture memory the level's models bring into the 3D view.
 *
 * The per-image limit is still a hard one: 4096 is the largest any exporter means to produce, and
 * `fittedTextureSize` draws a bigger picture smaller rather than handing the GPU 256 MB of one
 * texture. The level total is a **budget, not a refusal**: a model that would push the level past it
 * is drawn with its textures scaled down to fit. Refusing it used to fail the whole 3D view — the
 * person saw a preview that would not load and a message telling them to export a 216 MB scan again,
 * which is not a decision an editor should make for them.
 *
 * Only **model** textures count — a level's own walls, flats and sprites are already accounted for
 * by their own loader, and counting them here made the editor refuse a perfectly ordinary model once
 * a big map was open, with a message about "model textures" that the user could do nothing about.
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
 * Adds one model's images to a running total, without ever refusing it.
 *
 * `seen` and `pixels` are carried by the caller across models, so two models that share an image
 * pay for it once. An image with no readable size counts as nothing: the loader has already failed
 * the model for that, and a budget is not the place to report it.
 */
export function modelTexturePixels(scene, { seen = new Set(), pixels = 0 } = {}) {
  if (!(seen instanceof Set)) throw new TypeError('Model texture accounting needs a seen-images set');
  if (!Number.isFinite(pixels) || pixels < 0) throw new RangeError('Model texture accounting needs a pixel total');
  let total = pixels;
  for (const image of modelImages(scene)) {
    if (seen.has(image)) continue;
    seen.add(image);
    const width = Number(image.width), height = Number(image.height);
    if (Number.isFinite(width) && Number.isFinite(height) && width >= 1 && height >= 1) total += width * height;
  }
  return { seen, pixels: total };
}

/**
 * How much to shrink one model's textures so the level stays inside its budget.
 *
 * Decoded area scales with the square of the width, so half the pixels is 71% of the width. Never
 * zero: the smallest a picture can be drawn is one pixel, and a model of ten thousand tiny pictures
 * is allowed to overflow the budget rather than be replaced by nothing.
 */
export function fitScaleForBudget(pixels, remaining) {
  if (!Number.isFinite(pixels) || pixels <= 0) return 1;
  if (!Number.isFinite(remaining) || remaining >= pixels) return 1;
  return Math.max(1 / 4096, Math.sqrt(Math.max(remaining, 1) / pixels));
}
