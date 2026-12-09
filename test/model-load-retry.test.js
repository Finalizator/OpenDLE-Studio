import test from 'node:test';
import assert from 'node:assert/strict';
import { retryUnreadable } from '../shared/model-load-retry.js';

// A picture the browser refuses to decode is usually transient, so a load that came back short is
// tried again with fresh URLs. The count must belong to the attempt, not to a running total.
test('a load that comes back short is tried again, and the last count is the answer', async () => {
  const counts = [3, 0];
  const attempts = [];
  const result = await retryUnreadable(async attempt => {
    attempts.push(attempt);
    return { value: { scene: `scene-${attempt}` }, unreadable: counts[attempt] };
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.deepEqual(result, { value: { scene: 'scene-1' }, unreadable: 0 });
});

test('a load still short after every attempt answers the last count rather than throwing', async () => {
  let calls = 0;
  const result = await retryUnreadable(async () => ({ value: { scene: 'x' }, unreadable: ++calls }));
  assert.equal(calls, 2);
  assert.equal(result.unreadable, 2);
  assert.deepEqual(result.value, { scene: 'x' });
});
