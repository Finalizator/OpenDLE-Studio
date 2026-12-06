/**
 * DDS: the container a cubemap and a compressed sky usually ship in.
 *
 * A DDS file is a header and then the pixels, either raw or in a block-compressed format (the
 * "DXT" family). Browsers decode none of it, and the compressed blocks cannot be re-uploaded as
 * ordinary pixels — so the blocks are expanded here, in plain JavaScript, into the RGBA the rest of
 * the engine already knows how to draw. That keeps one code path for the editor's preview and the
 * game, and makes the decoding testable without a GPU.
 *
 * Supported: DXT1/BC1, DXT3/BC2, DXT5/BC3, and uncompressed 24/32-bit. Six-face files answer six
 * faces in `px, nx, py, ny, pz, nz` order; one-face files answer one.
 */

const MAGIC = 'DDS ';

/**
 * The largest picture this decoder expands: 4096 square. A sky is a quarter of that on a side, and
 * the limit is what keeps a malformed header from reserving gigabytes before the file is checked.
 */
export const MAX_DDS_PIXELS = 4096 * 4096;

const readU32 = (view, offset) => view.getUint32(offset, true);

/** The DDS header fields this module reads, with the parts it needs named. */
export function parseDdsHeader(bytes) {
  if (!bytes || bytes.length < 128) throw new Error('DDS file is shorter than its header');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== MAGIC) throw new Error(`Not a DDS file (starts with "${magic}")`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = readU32(view, 4);
  if (size !== 124) throw new Error(`DDS header is ${size} bytes, expected 124`);
  const height = readU32(view, 12), width = readU32(view, 16);
  const mipmaps = Math.max(1, readU32(view, 28) || 1);
  const fourCc = String.fromCharCode(bytes[84], bytes[85], bytes[86], bytes[87]);
  const pixelFlags = readU32(view, 80);
  const rgbBits = readU32(view, 88);
  const caps2 = readU32(view, 112);
  // DDSCAPS2_CUBEMAP: the six face bits follow it. A file that claims to be a cubemap but names
  // only some faces is still six faces here, because that is how it is sampled.
  const faces = (caps2 & 0x200) ? 6 : 1;
  const block = { DXT1: 'bc1', DXT3: 'bc2', DXT5: 'bc3' }[fourCc] || null;
  // Only the raw depths this decoder can read are accepted: a palette-indexed, luminance or
  // 16-bit file is a real DDS, but reading it three bytes at a time produced colours that came
  // from the neighbouring pixels instead of the promised refusal.
  const rgb = (pixelFlags & 0x40) !== 0 && (rgbBits === 24 || rgbBits === 32);
  const uncompressed = !block && rgb;
  if (!block && !uncompressed) {
    const described = /^[\x20-\x7e]{4}$/.test(fourCc) ? JSON.stringify(fourCc)
      : pixelFlags & 0x40 ? `${rgbBits}bpp RGB` : `${rgbBits}bpp indexed/luminance`;
    throw new Error(`Unsupported DDS pixel format ${described}; export DXT1/DXT3/DXT5 or 24/32-bit RGB(A)`);
  }
  const bytesPerPixel = uncompressed ? rgbBits / 8 : 0;
  const masks = [readU32(view, 92), readU32(view, 96), readU32(view, 100), readU32(view, 104)];
  const header = { width, height, mipmaps, faces, format: block || `raw${bytesPerPixel * 8}`, fourCc, bytesPerPixel,
    pixelFlags, caps2, channels: uncompressed ? rawChannels(bytesPerPixel, masks) : null,
    pitch: uncompressed ? rawPitch(width, bytesPerPixel, readU32(view, 8) & 0x8 ? readU32(view, 20) : 0) : 0 };
  assertDdsSize(bytes, header);
  return header;
}

/**
 * Refuses a picture the file cannot hold.
 *
 * The dimensions in the header are the writer's word: a truncated sky or a header-only file still
 * says `4096x4096`, and allocating that before noticing there are no pixels reserved four gigabytes
 * for a file of a hundred and twenty-eight bytes. A cubemap is checked for every face it declares
 * and a single image only for the largest mip, which is the only one this decoder expands.
 */
function assertDdsSize(bytes, header) {
  const { width, height, faces, mipmaps, format, bytesPerPixel } = header;
  const pixels = width * height;
  if (!width || !height) throw new Error('DDS image has no width or height');
  if (pixels > MAX_DDS_PIXELS) throw new Error(`DDS image of ${width}x${height} is too large to decode`);
  const level = (w, h) => format.startsWith('raw') ? w * h * bytesPerPixel
    : Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * (format === 'bc1' ? 8 : 16);
  let base = 0, w = width, h = height;
  for (let index = 0; index < mipmaps; index++) {
    base += level(w, h);
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  // A six-face file needs every face present; one image is complete with its largest mip, which is
  // what a writer that skipped the chain below it leaves behind.
  const needed = 128 + (faces > 1 ? faces * base : level(width, height));
  if (bytes.length < needed) throw new Error(`DDS file is truncated: ${needed} bytes promised, ${bytes.length} present`);
}

/**
 * Where each channel sits inside a pixel word.
 *
 * A DDS names its channels with four masks instead of by position, and the two disagree: the common
 * 32-bit `A8R8G8B8` says red is `0x00ff0000`, which in the file's little-endian bytes puts **blue**
 * first. Reading the bytes left to right answered red as blue and blue as red on every uncompressed
 * file. A mask of zero is not a channel: `X8R8G8B8` has no alpha and its fourth byte is padding, so
 * the pixel must decode opaque rather than at whatever the writer left there.
 *
 * Files that leave the masks empty (older tools, and this repository's own fixtures) are read as
 * plain little-endian RGBA, which is what the byte order already assumed.
 */
function rawChannels(bytesPerPixel, masks) {
  const given = masks.some(Boolean) ? masks
    : [0xff, 0xff00, 0xff0000, bytesPerPixel >= 4 ? 0xff000000 : 0];
  return given.map(mask => {
    if (!mask) return null;
    let shift = 0;
    while (shift < 32 && ((mask >>> shift) & 1) === 0) shift++;
    return { shift, max: (mask >>> shift) >>> 0 };
  });
}

/** The bytes one row of an uncompressed image takes: DDS pads every row to a four-byte boundary. */
function rawPitch(width, bytesPerPixel, declared) {
  const tight = width * bytesPerPixel;
  return declared >= tight ? declared : Math.ceil(tight / 4) * 4;
}

/** Expands one BC1 colour block (8 bytes) into 16 RGBA pixels. */
function decodeBc1Block(view, at, out, outOffset, outStride, punchThrough) {
  const c0 = view.getUint16(at, true), c1 = view.getUint16(at + 2, true);
  const bits = view.getUint32(at + 4, true);
  const colour = value => [
    Math.round(((value >> 11) & 31) * 255 / 31),
    Math.round(((value >> 5) & 63) * 255 / 63),
    Math.round((value & 31) * 255 / 31),
    255,
  ];
  const first = colour(c0), second = colour(c1);
  const palette = [first, second, [0, 0, 0, 255], [0, 0, 0, 255]];
  const c0Bigger = c0 > c1 || !punchThrough;
  if (c0Bigger) {
    for (let channel = 0; channel < 3; channel++)
      palette[2][channel] = Math.round((2 * first[channel] + second[channel]) / 3);
    for (let channel = 0; channel < 3; channel++)
      palette[3][channel] = Math.round((first[channel] + 2 * second[channel]) / 3);
    palette[2][3] = 255; palette[3][3] = 255;
  } else {
    for (let channel = 0; channel < 3; channel++)
      palette[2][channel] = Math.round((first[channel] + second[channel]) / 2);
    palette[2][3] = 255;
    // BC1's three-colour mode: the fourth entry is transparent black.
    palette[3] = [0, 0, 0, 0];
  }
  for (let pixel = 0; pixel < 16; pixel++) {
    const entry = palette[(bits >> (pixel * 2)) & 3];
    const at2 = outOffset + (pixel >> 2) * outStride + (pixel & 3) * 4;
    out[at2] = entry[0]; out[at2 + 1] = entry[1]; out[at2 + 2] = entry[2]; out[at2 + 3] = entry[3];
  }
}

/** Expands one BC3 alpha block (8 bytes, two 8-entry ramps) into the alpha channel of 16 pixels. */
function decodeBc3Alpha(view, at, out, outOffset, outStride) {
  const a0 = view.getUint8(at), a1 = view.getUint8(at + 1);
  let bitsLow = 0, bitsHigh = 0;
  for (let index = 0; index < 3; index++) bitsLow |= view.getUint8(at + 2 + index) << (8 * index);
  for (let index = 0; index < 3; index++) bitsHigh |= view.getUint8(at + 5 + index) << (8 * index);
  const ramp = new Array(8);
  ramp[0] = a0; ramp[1] = a1;
  if (a0 > a1) {
    for (let index = 1; index <= 6; index++) ramp[index + 1] = Math.round(((7 - index) * a0 + index * a1) / 7);
  } else {
    for (let index = 1; index <= 4; index++) ramp[index + 1] = Math.round(((5 - index) * a0 + index * a1) / 5);
    ramp[6] = 0; ramp[7] = 255;
  }
  for (let pixel = 0; pixel < 16; pixel++) {
    const value = pixel < 8 ? (bitsLow >> (pixel * 3)) & 7 : (bitsHigh >> ((pixel - 8) * 3)) & 7;
    const at2 = outOffset + (pixel >> 2) * outStride + (pixel & 3) * 4;
    out[at2 + 3] = ramp[value];
  }
}

/** Expands one BC2/BC3 explicit 4-bit alpha block into the alpha channel of 16 pixels. */
function decodeBc2Alpha(view, at, out, outOffset, outStride) {
  const low = view.getUint32(at, true), high = view.getUint32(at + 4, true);
  for (let pixel = 0; pixel < 16; pixel++) {
    const nibble = pixel < 8 ? (low >> (pixel * 4)) & 15 : (high >> ((pixel - 8) * 4)) & 15;
    const at2 = outOffset + (pixel >> 2) * outStride + (pixel & 3) * 4;
    out[at2 + 3] = nibble * 17;
  }
}

/**
 * Decodes one face (or one image) of a DDS file into RGBA bytes, top row first.
 *
 * Only the largest mip is expanded: a sky is drawn covered, and a mip chain here would cost four
 * times the memory to save a little texture bandwidth the GPU generates for itself.
 */
export function decodeDdsFace(bytes, header, face = 0) {
  const { width, height, format, faces, mipmaps, bytesPerPixel, pitch, channels } = header;
  const raw = format.startsWith('raw');
  // A block-compressed image is stored as whole 4x4 blocks, so it is decoded into that padded grid
  // and clipped afterwards: a row of blocks is not a row of pixels, and writing block padding into
  // a width*height buffer shifted every row of a picture whose width is not a multiple of four.
  const paddedWidth = Math.ceil(width / 4) * 4, paddedHeight = Math.ceil(height / 4) * 4;
  const out = new Uint8Array(raw ? width * height * 4 : paddedWidth * paddedHeight * 4);
  const stride = (raw ? width : paddedWidth) * 4;
  // Where this face's pixels start: every face repeats the whole mip chain.
  const faceSize = blockFaceSize(header);
  let at = 128 + face * faceSize;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (raw) {
    // The pixel is read as one little-endian word and each channel taken out by its mask, so a
    // packed format (the RGB565 mask sets real files use) decodes correctly as well.
    const [red, green, blue, alpha] = channels;
    const channel = (word, part) => part ? Math.round(((word & part.max << part.shift) >>> part.shift) * 255 / part.max) : null;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const source = at + y * pitch + x * bytesPerPixel;
        const word = bytesPerPixel >= 4
          ? view.getUint32(source, true)
          : bytes[source] | (bytes[source + 1] << 8) | (bytes[source + 2] << 16);
        const target = y * stride + x * 4;
        out[target] = channel(word, red);
        out[target + 1] = channel(word, green);
        out[target + 2] = channel(word, blue);
        out[target + 3] = alpha ? channel(word, alpha) : 255;
      }
    }
    return out;
  }
  const blocksWide = Math.max(1, Math.ceil(width / 4)), blocksHigh = Math.max(1, Math.ceil(height / 4));
  const blockBytes = format === 'bc1' ? 8 : 16;
  for (let by = 0; by < blocksHigh; by++) {
    for (let bx = 0; bx < blocksWide; bx++) {
      const blockAt = at + (by * blocksWide + bx) * blockBytes;
      const target = by * 4 * stride + bx * 4 * 4;
      if (format === 'bc1') decodeBc1Block(view, blockAt, out, target, stride, true);
      else {
        decodeBc1Block(view, blockAt + 8, out, target, stride, false);
        if (format === 'bc2') decodeBc2Alpha(view, blockAt, out, target, stride);
        else decodeBc3Alpha(view, blockAt, out, target, stride);
      }
    }
  }
  // Clip the block padding back off, row by row.
  return width % 4 === 0 && height % 4 === 0 ? out : cropBlocks(out, width, height);
}

function cropBlocks(padded, width, height) {
  const paddedWidth = Math.ceil(width / 4) * 4;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = y * paddedWidth * 4, to = y * width * 4;
    out.set(padded.subarray(from, from + width * 4), to);
  }
  return out;
}

/** The bytes one face takes, including its whole mip chain. */
function blockFaceSize({ width, height, format, mipmaps, bytesPerPixel }) {
  const blockBytes = format === 'bc1' ? 8 : format.startsWith('raw') ? 0 : 16;
  let size = 0, w = width, h = height;
  for (let level = 0; level < mipmaps; level++) {
    if (format.startsWith('raw')) size += w * h * bytesPerPixel;
    else size += Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * blockBytes;
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  return size;
}

/**
 * Decodes a whole DDS file: `{ width, height, faces: [rgba, …], cubemap }`.
 *
 * The face order is the one a cubemap samples in three.js (`px, nx, py, ny, pz, nz`), which is also
 * the order DDS stores them in.
 */
export function decodeDds(bytes) {
  const header = parseDdsHeader(bytes);
  const faces = [];
  for (let face = 0; face < header.faces; face++) faces.push(decodeDdsFace(bytes, header, face));
  return { width: header.width, height: header.height, faces, cubemap: header.faces === 6, format: header.format };
}
