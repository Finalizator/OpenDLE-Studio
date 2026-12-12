import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPayloadCache, compactPayload, compactToolText, expandPayload, forModel, payloadCompactionStats,
  retrievePayload, storePayload } from '../server/payload-compact.js';

const records = Array.from({ length: 12 }, (unused, index) => ({
  id: `entity_${index}`, name: `Object ${index}`, type: 'enemy', x: index * 64, y: -128, angle: 90,
}));

test('records collapse into a table that keeps every value', () => {
  const compact = compactPayload({ records, total: 12, offset: 0 });
  assert.deepEqual(compact.records.$cols, ['id', 'name', 'type', 'x', 'y', 'angle']);
  assert.equal(compact.records.$rows.length, 12);
  assert.deepEqual(compact.records.$rows[3], ['entity_3', 'Object 3', 'enemy', 192, -128, 90]);
  // Round trip: expanding gives back exactly what compaction was handed.
  assert.deepEqual(expandPayload(compact), { records, total: 12, offset: 0 });
  assert.ok(JSON.stringify(compact).length < JSON.stringify({ records, total: 12, offset: 0 }).length * 0.7,
    'a table of records is much smaller than the records');
});

test('a short list or a ragged one stays as it is', () => {
  const two = records.slice(0, 2);
  assert.deepEqual(compactPayload(two), two, 'two records are not worth a header row');
  const ragged = [{ id: 'a', x: 1 }, { id: 'b', x: 2 }, { id: 'c', x: 3, y: 4 }, { id: 'd', x: 4 }];
  assert.deepEqual(compactPayload(ragged), ragged, 'records with different keys are not a table');
});

test('null members are dropped and everything else is kept', () => {
  const compact = compactPayload({ id: 'x', ownerId: null, sheetId: 's', once: false, count: 0, name: '' });
  assert.deepEqual(compact, { id: 'x', sheetId: 's', once: false, count: 0, name: '' });
});

test('a stored original is returned exactly, and one pointer into it', () => {
  clearPayloadCache();
  const payload = { records, total: 12 };
  const ref = storePayload(payload);
  assert.equal(retrievePayload(ref).text, JSON.stringify(payload));
  assert.equal(retrievePayload(ref, { path: '/records/5/name' }).text, '"Object 5"');
  assert.equal(retrievePayload(ref, { offset: 0, limit: 5 }).text, JSON.stringify(payload).slice(0, 5));
  assert.throws(() => retrievePayload('p999'), /No stored payload/);
  assert.throws(() => retrievePayload(ref, { path: '/missing' }), /nothing at/);
});

test('a big answer keeps a reference to its original and a small one does not', () => {
  clearPayloadCache();
  const big = forModel({ records, total: 12 });
  assert.ok(big.ref, 'a compacted payload is retrievable');
  assert.equal(big.saved > 0, true);
  const original = JSON.parse(retrievePayload(big.ref).text);
  assert.deepEqual(original.records, records);
  const small = forModel({ ok: true });
  assert.equal(small.ref, null, 'nothing to look up for a two-word answer');
  clearPayloadCache();
});

test('an answer asked for uncompressed is not compressed again', () => {
  clearPayloadCache();
  const text = compactToolText({ records }, { compact: false });
  assert.equal(text, JSON.stringify({ records }), 'payload_get answers with the original verbatim');
  clearPayloadCache();
});

test('the text handed to a model is JSON with the table and the reference', () => {
  clearPayloadCache();
  const text = compactToolText({ records });
  const parsed = JSON.parse(text);
  assert.ok(parsed.records.$cols && parsed.records.$rows);
  assert.match(parsed.$ref, /^p[0-9a-z]+$/);
  // A bare list is wrapped, so the reference has somewhere to live.
  const bare = JSON.parse(compactToolText(records));
  assert.ok(bare.items.$cols && bare.items.$rows && bare.$ref);
  const stats = payloadCompactionStats();
  assert.ok(stats.original > stats.compact && stats.saved > 0);
  assert.ok(stats.ratio < 0.7, `ratio ${stats.ratio}`);
});
