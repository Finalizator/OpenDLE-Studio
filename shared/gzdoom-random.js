/*
 * SFMT-607 adapted from SFMT by Mutsuo Saito, Makoto Matsumoto and Hiroshima University.
 * Copyright (c) 2006, 2007 Mutsuo Saito, Makoto Matsumoto and Hiroshima University.
 * See Docs/licenses/sfmt.txt.
 */

const SIZE = 20;
const MASK = [0xfdff37ff, 0xef7f3f7d, 0xff777b7d, 0x7ff7fb2f];
const checksums = new Map();

function crc32(name) {
  if (checksums.has(name)) return checksums.get(name);
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(name)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  checksums.set(name, crc);
  return crc;
}

function initialize(name, seed) {
  const words = Array(SIZE).fill(0x8b8b8b8b);
  const keys = [crc32(name), seed];
  const mix = (value, multiplier) => Math.imul(value ^ (value >>> 27), multiplier) >>> 0;
  let value = mix(words[0] ^ words[8] ^ words[19], 1664525);
  words[8] = (words[8] + value) >>> 0;
  value = (value + keys.length) >>> 0;
  words[11] = (words[11] + value) >>> 0;
  words[0] = value;
  let i = 1;
  for (let j = 0; j < SIZE - 1; j++) {
    const mid = (i + 8) % SIZE, previous = (i + SIZE - 1) % SIZE, end = (i + 11) % SIZE;
    value = mix(words[i] ^ words[mid] ^ words[previous], 1664525);
    words[mid] = (words[mid] + value) >>> 0;
    value = (value + (j < keys.length ? keys[j] : 0) + i) >>> 0;
    words[end] = (words[end] + value) >>> 0;
    words[i] = value;
    i = (i + 1) % SIZE;
  }
  for (let j = 0; j < SIZE; j++) {
    const mid = (i + 8) % SIZE, previous = (i + SIZE - 1) % SIZE, end = (i + 11) % SIZE;
    value = mix((words[i] + words[mid] + words[previous]) >>> 0, 1566083941);
    words[mid] = (words[mid] ^ value) >>> 0;
    value = (value - i) >>> 0;
    words[end] = (words[end] ^ value) >>> 0;
    words[i] = value;
    i = (i + 1) % SIZE;
  }
  let parity = (words[0] & 1) ^ (words[3] & 0x5986f054);
  for (let shift = 16; shift > 0; shift >>= 1) parity ^= parity >> shift;
  if (!(parity & 1)) words[0] = (words[0] ^ 1) >>> 0;
  return { words, index: SIZE };
}

function generate(words) {
  let previous = 12, last = 16;
  for (let block = 0; block < SIZE; block += 4) {
    const a = words.slice(block, block + 4);
    const b = (block + 8) % SIZE;
    const c = words.slice(previous, previous + 4);
    const d = words.slice(last, last + 4);
    for (let lane = 0; lane < 4; lane++) {
      const left = (a[lane] << 24) | (lane ? a[lane - 1] >>> 8 : 0);
      const right = (c[lane] >>> 24) | (lane < 3 ? c[lane + 1] << 8 : 0);
      words[block + lane] = (a[lane] ^ left ^ ((words[b + lane] >>> 13) & MASK[lane]) ^
        right ^ (d[lane] << 15)) >>> 0;
    }
    previous = last;
    last = block;
  }
}

/** GZDoom's independently seeded, persistent named random streams. */
export function doomRandom32(state, name) {
  const random = state.doomRandom ||= { seed: 1, streams: new Map() };
  let stream = random.streams.get(name);
  if (!stream) {
    stream = initialize(name, random.seed);
    random.streams.set(name, stream);
  }
  if (stream.index === SIZE) {
    generate(stream.words);
    stream.index = 0;
  }
  return stream.words[stream.index++];
}

export function doomRandom2(state, name) {
  return (doomRandom32(state, name) & 255) - (doomRandom32(state, name) & 255);
}

export function doomRandomByte(state, name) {
  return doomRandom32(state, name) & 255;
}
