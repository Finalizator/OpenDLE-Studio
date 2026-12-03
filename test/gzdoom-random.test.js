import test from 'node:test';
import assert from 'node:assert/strict';
import { doomRandom2, doomRandom32 } from '../shared/gzdoom-random.js';

test('named SFMT-607 streams match GZDoom across a state refill', () => {
  const state = {};
  const reference = [
    1412460577, 1129174709, 3662680304, 630310899, 4019734375, 773583034,
    3846547934, 349059989, 3025969245, 3071409091, 241480871, 3384690461,
    2019707744, 297967439, 805628714, 4113242198, 2622656963, 548066251,
    597757282, 157894588, 4283145660, 2601678041, 2277144627, 1972624948,
    3969290217, 261457097, 1848938024, 1849087805, 3168328502, 213389740,
  ];
  assert.deepEqual(reference.map(() => doomRandom32(state, 'PosAttack')), reference);
  assert.equal(doomRandom32(state, 'SPosAttack'), 1452452009);
  assert.equal(doomRandom2({}, 'PosAttack'), (reference[0] & 255) - (reference[1] & 255));
});

test('named streams honor a different global seed', () => {
  const state = { doomRandom: { seed: 1234, streams: new Map() } };
  const reference = [
    3986495977, 1630750542, 231767382, 2028775221, 3338197245, 105840451,
    2844294377, 4183912562, 1581009936, 3052774685, 2306850911, 2362382579,
    3189409675, 487846569, 1907876759, 1537115763, 930302226, 989324896,
    2840338769, 3255268320, 3018097077, 1795711591, 3583768092, 4095022395,
  ];
  assert.deepEqual(reference.map(() => doomRandom32(state, 'PosAttack')), reference);
});
