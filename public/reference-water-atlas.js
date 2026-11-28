import * as THREE from 'three/webgpu';
import { Fn, If, bool, clamp, dFdx, dFdy, float, floor, fract, int, ivec2, length, log2, max, mix, select, textureLoad, vec2, vec3, vec4 } from 'three/tsl';

const MATERIAL_TEXELS = 10;

const mipFilters = [THREE.NearestMipmapNearestFilter, THREE.NearestMipmapLinearFilter,
  THREE.LinearMipmapNearestFilter, THREE.LinearMipmapLinearFilter];
const linearFilters = [THREE.LinearFilter, THREE.LinearMipmapNearestFilter, THREE.LinearMipmapLinearFilter];
const linearMips = [THREE.NearestMipmapLinearFilter, THREE.LinearMipmapLinearFilter];

function validateTexture(map) {
  if (map.format !== THREE.RGBAFormat || map.type !== THREE.UnsignedByteType ||
      ![THREE.NearestFilter, THREE.LinearFilter, ...mipFilters].includes(map.minFilter) ||
      ![THREE.NearestFilter, THREE.LinearFilter].includes(map.magFilter) ||
      map.isRenderTargetTexture || map.isCubeTexture || map.isArrayTexture || map.channel !== 0 ||
      ![THREE.NoColorSpace, THREE.SRGBColorSpace].includes(map.colorSpace)) {
    throw new Error(`Water ray atlas supports RGBA8 textures with standard filters on UV channel 0; ` +
      `texture ${map.name || map.uuid} has format=${map.format}, type=${map.type}, min=${map.minFilter}, ` +
      `mag=${map.magFilter}, channel=${map.channel}, colorSpace=${map.colorSpace}, ` +
      `renderTarget=${Boolean(map.isRenderTargetTexture)}, cube=${Boolean(map.isCubeTexture)}, array=${Boolean(map.isArrayTexture)}`);
  }
  const width = map.image?.width, height = map.image?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('Water ray texture has no loaded image');
  }
  return { width, height };
}

function pixelsFor(map) {
  const { width, height } = validateTexture(map);
  const image = map.image;
  let pixels;
  if (image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray) {
    if (image.data.length !== width * height * 4) throw new Error('Water ray texture data has an invalid size');
    pixels = image.data;
  } else {
    if (typeof document === 'undefined') throw new Error('Water ray image extraction requires a document');
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Cannot create a water ray texture extraction canvas');
    context.drawImage(image, 0, 0, width, height);
    pixels = context.getImageData(0, 0, width, height).data;
  }
  return { width, height, pixels };
}

function wrapCode(value) {
  if (value === THREE.ClampToEdgeWrapping) return 0;
  if (value === THREE.RepeatWrapping) return 1;
  if (value === THREE.MirroredRepeatWrapping) return 2;
  throw new Error('Unsupported water ray texture wrapping');
}

/**
 * Pack nearest- or linear-filtered level textures and update their material records as
 * colours, scrolling and alpha change. Structural changes require a rebuild.
 * The atlas never resizes source images or silently drops a texture.
 */
export function createWaterMaterialAtlas(materials, { maxSize = 4096 } = {}) {
  if (!Array.isArray(materials)) throw new TypeError('Water ray materials must be an array');
  if (!Number.isInteger(maxSize) || maxSize < 1) throw new RangeError('Invalid water ray atlas size');
  const textures = new Map(), entries = materials.map((material, index) => {
    if (!material?.isMaterial || !material.color?.isColor) throw new TypeError(`Water ray material ${index} has no base colour`);
    for (const map of [material.map, material.alphaMap]) {
      if (map && !textures.has(map)) textures.set(map, pixelsFor(map));
    }
    return { material, map: material.map, alphaMap: material.alphaMap, transparent: material.transparent };
  });
  const ordered = [...textures.entries()].sort((a, b) => b[1].height - a[1].height || b[1].width - a[1].width);
  const hasLinear = ordered.some(([map]) => linearFilters.includes(map.minFilter) || map.magFilter === THREE.LinearFilter);
  const hasMips = ordered.some(([map]) => mipFilters.includes(map.minFilter));
  const hasMixed = ordered.some(([map]) => !mipFilters.includes(map.minFilter) && map.minFilter !== map.magFilter);
  const hasAlphaTest = entries.some(({ material }) => material.alphaTest > 0);
  const hasAlphaMap = entries.some(({ alphaMap }) => alphaMap);
  const hasSrgb = ordered.some(([map]) => map.colorSpace === THREE.SRGBColorSpace);
  let x = 0, y = 0, rowHeight = 0, usedWidth = 1;
  const mipLevels = [];
  for (const [map, image] of ordered) {
    image.filter = map.minFilter;
    image.levels = [];
    let width = image.width, height = image.height;
    do {
      if (width > maxSize || height > maxSize) throw new RangeError('A water ray texture exceeds the atlas limit');
      if (x + width > maxSize) { y += rowHeight; x = 0; rowHeight = 0; }
      if (y + height > maxSize) throw new RangeError('Water ray textures exceed the atlas limit');
      const level = { x, y, width, height };
      image.levels.push(level); mipLevels.push(level);
      x += width; rowHeight = Math.max(rowHeight, height); usedWidth = Math.max(usedWidth, x);
      if (!mipFilters.includes(map.minFilter) || (width === 1 && height === 1)) break;
      width = Math.max(1, Math.floor(width / 2)); height = Math.max(1, Math.floor(height / 2));
    } while (true);
    image.x = image.levels[0].x; image.y = image.levels[0].y;
    image.mipStart = mipLevels.length - image.levels.length;
  }
  const atlasWidth = usedWidth, atlasHeight = Math.max(1, y + rowHeight);
  const atlasData = new Uint8Array(atlasWidth * atlasHeight * 4);
  function copyImage(map, image, pixels) {
    let data = new Uint8Array(image.width * image.height * 4);
    for (let row = 0; row < image.height; row++) {
      const source = (map.flipY ? image.height - row - 1 : row) * image.width * 4;
      data.set(pixels.subarray(source, source + image.width * 4), row * image.width * 4);
    }
    const decode = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    const encode = value => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
    for (let index = 0; index < image.levels.length; index++) {
      const level = image.levels[index];
      for (let row = 0; row < level.height; row++) {
        atlasData.set(data.subarray(row * level.width * 4, (row + 1) * level.width * 4),
          ((level.y + row) * atlasWidth + level.x) * 4);
      }
      if (index + 1 === image.levels.length) break;
      const next = image.levels[index + 1], reduced = new Uint8Array(next.width * next.height * 4);
      for (let row = 0; row < next.height; row++) for (let column = 0; column < next.width; column++) {
        for (let channel = 0; channel < 4; channel++) {
          let sum = 0;
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
            const sx = Math.min(level.width - 1, column * 2 + dx), sy = Math.min(level.height - 1, row * 2 + dy);
            const value = data[(sy * level.width + sx) * 4 + channel] / 255;
            sum += channel < 3 && map.colorSpace === THREE.SRGBColorSpace ? decode(value) : value;
          }
          const value = sum / 4;
          reduced[(row * next.width + column) * 4 + channel] = Math.round(255 *
            (channel < 3 && map.colorSpace === THREE.SRGBColorSpace ? encode(value) : value));
        }
      }
      data = reduced;
    }
  }
  for (const [map, image] of ordered) {
    copyImage(map, image, image.pixels); image.version = map.version; image.flipY = map.flipY;
    image.colorSpace = map.colorSpace; delete image.pixels;
  }
  const atlas = new THREE.DataTexture(atlasData, atlasWidth, atlasHeight, THREE.RGBAFormat, THREE.UnsignedByteType);
  atlas.minFilter = atlas.magFilter = THREE.NearestFilter;
  atlas.needsUpdate = true;
  const recordWidth = Math.min(maxSize, Math.max(MATERIAL_TEXELS, MATERIAL_TEXELS * entries.length));
  const recordHeight = Math.max(1, Math.ceil(MATERIAL_TEXELS * entries.length / recordWidth));
  if (recordWidth > maxSize || recordHeight > maxSize) {
    atlas.dispose();
    throw new RangeError('Water ray materials exceed the metadata texture limit');
  }
  const data = new Float32Array(recordWidth * recordHeight * 4);
  const records = new THREE.DataTexture(data, recordWidth, recordHeight, THREE.RGBAFormat, THREE.FloatType);
  records.minFilter = records.magFilter = THREE.NearestFilter;
  const mipWidth = Math.min(maxSize, Math.max(1, mipLevels.length)), mipHeight = Math.max(1, Math.ceil(mipLevels.length / mipWidth));
  if (mipHeight > maxSize) { atlas.dispose(); records.dispose(); throw new RangeError('Water ray mip metadata exceeds the texture limit'); }
  const mipData = new Float32Array(mipWidth * mipHeight * 4);
  for (let index = 0; index < mipLevels.length; index++) {
    const level = mipLevels[index];
    mipData.set([level.x, level.y, level.width, level.height], index * 4);
  }
  const mips = new THREE.DataTexture(mipData, mipWidth, mipHeight, THREE.RGBAFormat, THREE.FloatType);
  mips.minFilter = mips.magFilter = THREE.NearestFilter; mips.needsUpdate = true;
  let disposed = false;
  function writeMap(offset, map) {
    if (!map) { data.set([-1, 0, 0, 0], offset); return; }
    const image = textures.get(map);
    if (map.matrixAutoUpdate) map.updateMatrix();
    const matrix = map.matrix.elements;
    data.set([image.x, image.y, image.width, image.height], offset);
    data.set([matrix[0], matrix[3], matrix[6], wrapCode(map.wrapS) + (linearFilters.includes(map.minFilter) ? 3 : 0)], offset + 4);
    data.set([matrix[1], matrix[4], matrix[7], wrapCode(map.wrapT)], offset + 8);
  }
  function update() {
    if (disposed) throw new Error('The water material atlas has been disposed');
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index], material = entry.material, offset = index * MATERIAL_TEXELS * 4;
      if (material.map !== entry.map || material.alphaMap !== entry.alphaMap || material.transparent !== entry.transparent) {
        throw new Error('Water ray material structure changed; rebuild the atlas');
      }
      if (![material.opacity, material.alphaTest, material.color.r, material.color.g, material.color.b].every(Number.isFinite)) {
        throw new RangeError('Water ray material contains non-finite colour or alpha');
      }
      if (!hasAlphaTest && material.alphaTest > 0) throw new Error('Water ray alpha testing changed; rebuild the atlas');
      data.set([material.color.r, material.color.g, material.color.b, material.opacity], offset);
      writeMap(offset + 4, entry.map);
      writeMap(offset + 16, entry.alphaMap);
      data.set([material.alphaTest, entry.transparent ? 1 : 0,
        entry.map?.colorSpace === THREE.SRGBColorSpace ? 1 : 0,
        entry.alphaMap?.colorSpace === THREE.SRGBColorSpace ? 1 : 0], offset + 28);
      for (const [slot, map] of [[32, entry.map], [36, entry.alphaMap]]) {
        const image = textures.get(map);
        data.set(image ? [image.mipStart, image.levels.length,
          linearMips.includes(map.minFilter) ? 1 : 0, map.magFilter === THREE.LinearFilter ? 1 : 0] : [0, 0, 0, 0], offset + slot);
      }
    }
    for (const [map, image] of ordered) {
      const { width, height } = validateTexture(map);
      if (!hasSrgb && map.colorSpace === THREE.SRGBColorSpace) {
        throw new Error('Water ray texture color space changed; rebuild the atlas');
      }
      if (!hasLinear && (linearFilters.includes(map.minFilter) || map.magFilter === THREE.LinearFilter)) {
        throw new Error('Water ray texture filtering changed; rebuild the atlas');
      }
      if (!hasMixed && !hasMips && map.minFilter !== map.magFilter) {
        throw new Error('Water ray texture filtering changed; rebuild the atlas');
      }
      if ((mipFilters.includes(image.filter) || mipFilters.includes(map.minFilter)) && image.filter !== map.minFilter) {
        throw new Error('Water ray mip filtering changed; rebuild the atlas');
      }
      if (width !== image.width || height !== image.height) {
        throw new Error('Water ray texture dimensions changed; rebuild the atlas');
      }
      if (map.version === image.version && map.flipY === image.flipY && map.colorSpace === image.colorSpace) continue;
      const current = pixelsFor(map);
      copyImage(map, image, current.pixels);
      image.version = map.version;
      image.flipY = map.flipY;
      image.colorSpace = map.colorSpace;
      atlas.needsUpdate = true;
    }
    records.needsUpdate = true;
  }
  try { update(); } catch (error) { atlas.dispose(); records.dispose(); mips.dispose(); throw error; }
  const loadRecord = (id, offset) => {
    const at = float(id).mul(MATERIAL_TEXELS).add(offset);
    return textureLoad(records, ivec2(int(at.mod(recordWidth)), int(floor(at.div(recordWidth)))));
  };
  const wrap = (value, mode) => select(mode.equal(0), clamp(value, 0, 0.99999994),
    select(mode.equal(1), fract(value), float(1).sub(fract(value.mul(0.5)).mul(2).sub(1).abs())));
  const srgb = color => mix(color.div(12.92), color.add(0.055).div(1.055).pow(2.4), color.greaterThan(0.04045));
  const filtered = (id, coord, slot, colorSpace, channel = null) => Fn(() => {
    const bounds = loadRecord(id, slot), mx = loadRecord(id, slot + 1), my = loadRecord(id, slot + 2);
    const u = mx.x.mul(coord.x).add(mx.y.mul(coord.y)).add(mx.z);
    const v = my.x.mul(coord.x).add(my.y.mul(coord.y)).add(my.z);
    const position = vec2(u, v);
    const info = loadRecord(id, slot === 1 ? 8 : 9);
    const read = (point, rectangle) => {
      const wrapped = vec2(wrap(point.x, mx.w.mod(3)), wrap(point.y, my.w));
      const pixel = floor(wrapped.mul(rectangle.zw)).min(rectangle.zw.sub(1)).add(rectangle.xy);
      const value = textureLoad(atlas, ivec2(pixel));
      if (channel) {
        const component = value[channel];
        return channel === 'g' && hasSrgb ? select(colorSpace.greaterThan(0), srgb(component), component) : component;
      }
      return hasSrgb ? vec4(select(colorSpace.greaterThan(0), srgb(value.rgb), value.rgb), value.a) : value;
    };
    const sampleLevel = (rectangle, linear) => {
      if (!hasLinear) return read(position, rectangle);
      const result = (channel ? float(0) : vec4(0)).toVar();
      If(linear, () => {
        const point = position.mul(rectangle.zw).sub(0.5), base = floor(point), fraction = point.sub(base);
        const at = offset => base.add(offset).add(0.5).div(rectangle.zw);
        result.assign(mix(mix(read(at(vec2(0, 0)), rectangle), read(at(vec2(1, 0)), rectangle), fraction.x),
          mix(read(at(vec2(0, 1)), rectangle), read(at(vec2(1, 1)), rectangle), fraction.x), fraction.y));
      }).Else(() => result.assign(read(position, rectangle)));
      return result;
    };
    if (!hasMips && !hasMixed) return sampleLevel(bounds, mx.w.greaterThanEqual(3));
    const rho = max(length(dFdx(position).mul(bounds.zw)), length(dFdy(position).mul(bounds.zw)));
    if (!hasMips) return sampleLevel(bounds, select(rho.lessThanEqual(1), info.w.greaterThan(0), mx.w.greaterThanEqual(3)));
    const lod = clamp(log2(max(rho, 0.000001)), 0, info.y.sub(1).max(0));
    const lower = select(info.z.greaterThan(0), floor(lod), floor(lod.add(0.5)));
    const upper = lower.add(1).min(info.y.sub(1).max(0));
    const loadMip = level => {
      const at = info.x.add(level);
      return textureLoad(mips, ivec2(int(at.mod(mipWidth)), int(floor(at.div(mipWidth)))));
    };
    const linear = select(rho.lessThanEqual(1), info.w.greaterThan(0), mx.w.greaterThanEqual(3));
    const first = sampleLevel(loadMip(lower), linear);
    const second = sampleLevel(loadMip(upper), linear);
    return mix(first, second, select(info.z.greaterThan(0), fract(lod), float(0)));
  })();
  const texel = (id, coord, slot, colorSpace) => filtered(id, coord, slot, colorSpace);
  const alphaTexel = (id, coord, slot, colorSpace, channel) => filtered(id, coord, slot, colorSpace, channel);
  const sample = (id, uv) => Fn(() => {
      const color = loadRecord(id, 0), base = loadRecord(id, 1), alpha = loadRecord(id, 4), options = loadRecord(id, 7);
      const result = color.toVar();
      If(base.x.greaterThanEqual(0), () => {
        result.mulAssign(texel(id, uv, 1, options.z));
      });
      if (hasAlphaMap) If(alpha.x.greaterThanEqual(0), () => {
        result.a.mulAssign(texel(id, uv, 4, options.w).g);
      });
      return result;
  })();
  function acceptHit(id, uv) {
    if (!hasAlphaTest) return bool(true);
    return Fn(() => {
      const options = loadRecord(id, 7), accepted = bool(true).toVar();
      If(options.x.greaterThan(0), () => {
        const base = loadRecord(id, 1), alpha = loadRecord(id, 4), coverage = loadRecord(id, 0).w.toVar();
        If(base.x.greaterThanEqual(0), () => coverage.mulAssign(alphaTexel(id, uv, 1, options.z, 'a')));
        if (hasAlphaMap) If(alpha.x.greaterThanEqual(0), () => {
          coverage.mulAssign(alphaTexel(id, uv, 4, options.w, 'g'));
        });
        accepted.assign(coverage.greaterThan(options.x));
      });
      return accepted;
    })();
  }
  function coverage(id, alpha) { return select(loadRecord(id, 7).y.greaterThan(0), clamp(alpha, 0, 1), float(1)); }
  return { atlas, records, mips, sample, acceptHit, coverage, update, textureCount: textures.size, materialCount: entries.length,
    dispose() { if (!disposed) { disposed = true; atlas.dispose(); records.dispose(); mips.dispose(); } } };
}
