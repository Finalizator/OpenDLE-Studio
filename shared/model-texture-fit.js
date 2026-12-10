/**
 * Drawing a model's textures at a size the level can hold.
 *
 * A model texture is usually a decoded picture, which a 2D canvas can draw smaller. Not every
 * texture in a scene is: a `KHR_materials_pbrSpecularGlossiness` material carries a roughness map
 * this engine derived from the glossiness channel, and that texture's image is a typed array shaped
 * `{ data, width, height }`. Handing one of those to `drawImage` throws a `TypeError`, and the throw
 * took the whole 3D view down with it — every object in the level, not just the model whose texture
 * it was. Fitting is a quality reduction, so a texture it cannot read is left as it is.
 */

import { fittedTextureSize } from './model-texture-budget.js';

/** Whether a texture's `image` is something a 2D canvas can draw. */
export function canvasSource(image) {
  if (!image || !(image.width > 0) || !(image.height > 0)) return false;
  for (const name of ['HTMLImageElement', 'HTMLCanvasElement', 'ImageBitmap', 'OffscreenCanvas',
    'HTMLVideoElement', 'SVGImageElement', 'VideoFrame']) {
    const type = globalThis[name];
    if (typeof type === 'function' && image instanceof type) return true;
  }
  return false;
}

/**
 * A typed-array texture drawn smaller, by picking the nearest source pixel.
 *
 * Averaging would need a full-size copy of the source, and this only runs when the level's texture
 * budget forbids the texture as it is — where a slightly coarser derived roughness map is exactly
 * the trade being made. Answers `null` for an image this cannot read, so a caller can leave the
 * texture alone instead of failing the level.
 */
export function resamplePixels(image, width, height) {
  if (!image || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const source = image.data;
  if (!(source instanceof Uint8Array || source instanceof Uint8ClampedArray)) return null;
  const pixels = Number(image.width) * Number(image.height);
  if (!Number.isFinite(pixels) || pixels < 1) return null;
  const channels = source.length / pixels;
  if (!Number.isInteger(channels) || channels < 1 || channels > 4) return null;
  const scaled = new Uint8Array(Math.round(width) * Math.round(height) * channels);
  const targetWidth = Math.round(width), targetHeight = Math.round(height);
  for (let y = 0; y < targetHeight; y++) {
    const row = Math.min(image.height - 1, Math.floor((y + 0.5) * image.height / targetHeight)) * image.width;
    for (let x = 0; x < targetWidth; x++) {
      const from = (row + Math.min(image.width - 1, Math.floor((x + 0.5) * image.width / targetWidth))) * channels;
      const to = (y * targetWidth + x) * channels;
      for (let channel = 0; channel < channels; channel++) scaled[to + channel] = source[from + channel];
    }
  }
  return { data: scaled, width: targetWidth, height: targetHeight };
}

/**
 * Draws a model's textures at a size the level can hold.
 *
 * `scale` is the share of the original width to keep: 1 keeps every picture as exported, and a
 * smaller one is what the level's pixel budget allows. The per-image limit applies on top, so a
 * 8192 texture is drawn at 4096 even when the budget is wide open. `canvas` makes the drawing
 * canvas, which is the browser's by default and what a test can replace.
 */
export function fitModelTextures(root, { scale = 1, canvas = defaultCanvas } = {}) {
  const images = new Map();
  root?.traverse?.(node => {
    const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
    for (const material of list) {
      for (const value of Object.values(material || {})) {
        if (!value?.isTexture || !value.image) continue;
        if (!images.has(value.image)) images.set(value.image, new Set());
        images.get(value.image).add(value);
      }
    }
  });
  for (const [image, textures] of images) {
    // A picture with no pixels left — a bitmap already closed, a canvas already emptied — cannot be
    // fitted from: drawing it produced an empty texture, and an empty texture is a black model.
    if (!(image?.width > 0) || !(image?.height > 0)) continue;
    const fit = fittedTextureSize(Math.round(image.width * scale), Math.round(image.height * scale));
    if (!fit || fit.width === image.width && fit.height === image.height) continue;
    if (!canvasSource(image)) {
      const resampled = resamplePixels(image, fit.width, fit.height);
      if (!resampled) continue;
      // A `DataTexture` keeps working with a typed-array image, so its pixels are swapped for the
      // smaller ones instead of a canvas it could never be uploaded from.
      for (const texture of textures) {
        texture.image = resampled;
        texture.needsUpdate = true;
      }
      continue;
    }
    const surface = canvas(fit.width, fit.height);
    if (!surface) continue;
    const context = surface.getContext('2d');
    if (!context) continue;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, fit.width, fit.height);
    for (const texture of textures) {
      texture.image = surface;
      texture.needsUpdate = true;
    }
    // Read the size before closing: a closed bitmap reports 0x0, and the fitted-from note is what a
    // report reads when a model has to be judged by the picture behind its map.
    const source = `${image.width}x${image.height}`;
    // The decoded bitmap the canvas replaced is not used by anything now, and a model's worth of
    // them is a quarter of a gigabyte: a `ImageBitmap` holds its pixels until it is closed.
    try { image.close?.(); } catch { /* a picture without a close is not a bitmap */ }
    // `dataset` on a canvas is a read-only view of its data attributes; assigning it threw, and the
    // throw took the whole 3D preview with it the first time a model actually had to be fitted.
    surface.dataset.fittedFrom = source;
  }
  return root;
}

/** The browser's canvas, when there is a browser. */
function defaultCanvas(width, height) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
}
