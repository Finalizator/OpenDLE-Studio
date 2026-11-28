import test from 'node:test';
import assert from 'node:assert/strict';
import { idleWaterDrops } from '../shared/reference-water-idle.js';
import { contactWaterDrops } from '../shared/reference-water-contact.js';

/** A repeatable stand-in for Math.random that never leaves [0, 1). */
function sequence(...values) {
  let index = 0;
  return () => values[index++ % values.length];
}

test('a still pool keeps receiving waves, at a rate the dial sets', () => {
  const quiet = idleWaterDrops({ seconds: 3, intensity: 0 });
  assert.deepEqual(quiet, { drops: [], elapsed: 0 });
  const slow = idleWaterDrops({ seconds: 3, intensity: 0.5, random: sequence(0.1, 0.6, 0.3, 0.9) });
  assert.equal(slow.drops.length, 3);
  const fast = idleWaterDrops({ seconds: 3, intensity: 1, random: sequence(0.1, 0.6, 0.3, 0.9) });
  assert.equal(fast.drops.length, 6);
  for (const drop of fast.drops) {
    assert.ok(drop.x >= -1 && drop.x <= 1 && drop.z >= -1 && drop.z <= 1);
    assert.ok(drop.radius > 0 && drop.strength > 0);
  }
  assert.ok(Math.abs(fast.drops[0].x + 0.8) < 1e-12 && Math.abs(fast.drops[0].z - 0.2) < 1e-12);
  assert.ok(Math.abs(fast.drops[0].radius - 0.027) < 1e-12);
  assert.ok(Math.abs(fast.drops[0].strength - 0.0242) < 1e-12);
});

test('idle waves carry the leftover time instead of bunching drops up', () => {
  const first = idleWaterDrops({ seconds: 0.2, intensity: 1, random: sequence(0.5, 0.5, 0.5, 0.5) });
  assert.equal(first.drops.length, 0);
  const second = idleWaterDrops({ elapsed: first.elapsed, seconds: 0.2, intensity: 1, random: sequence(0.5) });
  assert.equal(second.drops.length, 0);
  const third = idleWaterDrops({ elapsed: second.elapsed, seconds: 0.2, intensity: 1, random: sequence(0.5) });
  assert.equal(third.drops.length, 1);
  assert.ok(third.elapsed < 0.45);
});

test('idle waves refuse a bad schedule rather than spinning', () => {
  assert.throws(() => idleWaterDrops({ seconds: -1, intensity: 1 }), /non-negative elapsed time/);
  assert.throws(() => idleWaterDrops({ seconds: 1, intensity: -1 }), /non-negative/);
  assert.throws(() => idleWaterDrops({ seconds: 1, intensity: 1, interval: 0 }), /interval must be positive/);
  assert.throws(() => idleWaterDrops({ seconds: 1, intensity: 1, random: () => 1 }), /\[0, 1\)/);
});

const frame = { center: [0, 0, 0], tangentU: [1, 0, 0], normal: [0, 1, 0], tangentV: [0, 0, 1], extent: [100, 100] };

test('an object at the surface raises a wave where it touched', () => {
  const { drops, contacts } = contactWaterDrops({ frame, time: 0,
    objects: [{ id: 'barrel', position: [25, 2, -25], velocity: [0, -3, 0] }] });
  assert.equal(drops.length, 1);
  assert.equal(drops[0].id, 'barrel');
  assert.ok(Math.abs(drops[0].u - 0.75) < 1e-12);
  assert.ok(Math.abs(drops[0].v - 0.25) < 1e-12);
  assert.ok(drops[0].strength > 0 && drops[0].strength <= 0.07);
  assert.deepEqual([...contacts.keys()], ['barrel']);
});

test('an object far above or beside the surface leaves it alone', () => {
  const above = contactWaterDrops({ frame, time: 0,
    objects: [{ id: 'a', position: [0, 40, 0], velocity: [0, 0, 0] }] });
  const beside = contactWaterDrops({ frame, time: 0,
    objects: [{ id: 'b', position: [400, 0, 0], velocity: [0, 0, 0] }] });
  assert.equal(above.drops.length, 0);
  assert.equal(beside.drops.length, 0);
});

test('a resting object trails at the dialled rate, and a crossing splashes harder', () => {
  const resting = contactWaterDrops({ frame, time: 0,
    objects: [{ id: 'player', position: [0, 1, 0], velocity: [4, 0, 0] }] });
  const soon = contactWaterDrops({ frame, time: 0.05, previous: resting.contacts,
    objects: [{ id: 'player', position: [1, 1, 0], velocity: [4, 0, 0] }] });
  assert.equal(soon.drops.length, 0);
  const later = contactWaterDrops({ frame, time: 0.2, previous: soon.contacts,
    objects: [{ id: 'player', position: [4, 1, 0], velocity: [4, 0, 0] }] });
  assert.equal(later.drops.length, 1);
  const crossing = contactWaterDrops({ frame, time: 0.25, previous: later.contacts,
    objects: [{ id: 'player', position: [5, -1, 0], velocity: [4, -6, 0] }] });
  assert.equal(crossing.drops.length, 1);
  assert.ok(crossing.drops[0].strength > later.drops[0].strength);
});

test('turning the dial off costs nothing and forgets the history', () => {
  const contact = contactWaterDrops({ frame, time: 0, intensity: 0,
    objects: [{ id: 'player', position: [0, 0, 0], velocity: [0, 0, 0] }] });
  assert.deepEqual(contact, { drops: [], contacts: new Map() });
  assert.throws(() => contactWaterDrops({ time: 0, objects: [] }), /surface frame/);
  assert.throws(() => contactWaterDrops({ frame, time: NaN, objects: [] }), /non-negative time/);
  assert.throws(() => contactWaterDrops({ frame, time: 0, objects: [{ position: [0, 0] }] }), /finite position/);
});
