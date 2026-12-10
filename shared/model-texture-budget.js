/**
 * How much decoded texture memory the level's models bring into the 3D view.
 *
 * There is no fixed ceiling any more: the budget is derived from the machine the editor is running
 * on (`navigator.deviceMemory`, which Chromium reports in whole gigabytes), at 64 megapixels of
 * model art per reported gigabyte — a quarter of that memory as RGBA at four bytes a pixel. The
 * hard-coded 64 megapixels it replaced was what a 1 GB machine could take, and on real hardware it
 * starved a level's second and third model down to nothing: three placed models reported "its
 * textures are drawn at 0%" and the editor died anyway.
 *
 * The budget is an allocation, not a refusal, and it is shared **fairly**: every model in the level
 * is reserved a share before the first one loads, so the last model is not the one that pays for the
 * others. Nothing is ever drawn below `MODEL_TEXTURE_MIN_SCALE` — a model scaled into mush is worse
 * than one that overruns the budget and says so.
 *
 * Only **model** textures count — a level's own walls, flats and sprites are already accounted for
 * by their own loader.
 */
export const MODEL_TEXTURE_LIMITS = Object.freeze({ maxSize: 8192, pixelsPerDeviceGB: 64 * 1024 * 1024 });

/** Never draw a model's textures below this share of their own size: below it there is nothing left. */
export const MODEL_TEXTURE_MIN_SCALE = 1 / 8;

/**
 * The device memory Chromium reports, in gigabytes.
 *
 * `navigator.deviceMemory` is capped at 8 and absent outside a browser, so an unknown machine is
 * treated as a capable one rather than as a small one.
 */
export function reportedDeviceMemoryGB(navigatorLike = globalThis.navigator) {
  const value = Number(navigatorLike?.deviceMemory);
  return Number.isFinite(value) && value > 0 ? value : 8;
}

/** The pixels of model texture this machine is budgeted, derived from its own memory. */
export function textureBudgetPixels(deviceMemoryGB = reportedDeviceMemoryGB()) {
  const memory = Number.isFinite(deviceMemoryGB) && deviceMemoryGB > 0 ? deviceMemoryGB : 8;
  return Math.max(MODEL_TEXTURE_LIMITS.pixelsPerDeviceGB, Math.floor(memory * MODEL_TEXTURE_LIMITS.pixelsPerDeviceGB));
}

/**
 * The size a model texture is drawn at: never larger than the per-image limit, and never stretched.
 *
 * 8192 is the largest texture WebGPU guarantees any device can take, so a picture past it is drawn
 * smaller rather than handed to a GPU that may refuse to allocate it; nothing smaller is touched.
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
  if (!(seen instanceof Set || seen instanceof WeakSet)) throw new TypeError('Model texture accounting needs a seen-images set');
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

/**
 * How much to shrink one model when the level has more models still to load.
 *
 * `reserved` is what the models after this one are entitled to, so the first model loaded does not
 * spend the whole budget and leave the rest at nothing — that is exactly what "its textures are
 * drawn at 0%" was. The scale never goes below `MODEL_TEXTURE_MIN_SCALE`: past that a model is
 * illegible, and overrunning the budget with a visible model beats meeting it with an invisible one.
 */
export function fitScaleForShare(pixels, { remaining, reserved = 0 } = {}) {
  const scale = fitScaleForBudget(pixels, Math.max(1, (Number(remaining) || 0) - (Number(reserved) || 0)));
  return Math.min(1, Math.max(MODEL_TEXTURE_MIN_SCALE, scale));
}
