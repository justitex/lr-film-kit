import assert from 'node:assert/strict';
import test from 'node:test';
import { IPHONE_BATCH_LIMIT, normalizeBatchIds, planIphoneBatch } from '../src/iphone-export-batch.js';

const items = new Map([
  ['raw-edited', { id: 'raw-edited', name: 'A.ARW', mediaType: 'raw', raw: true }],
  ['raw-plain', { id: 'raw-plain', name: 'B.ARW', mediaType: 'raw', raw: true }],
  ['jpg', { id: 'jpg', name: 'C.JPG', mediaType: 'jpeg', raw: false }],
  ['mp4', { id: 'mp4', name: 'D.MP4', mediaType: 'video', raw: false }],
]);
const deps = {
  getItem: (id) => items.get(id) ?? null,
  isEdited: async (item) => item.id === 'raw-edited',
};

test('iPhone batch keeps only edited RAW and explains every skip', async () => {
  const { accepted, skipped } = await planIphoneBatch(['raw-edited', 'raw-plain', 'jpg', 'mp4', 'gone'], deps);
  assert.deepEqual(accepted.map((item) => item.id), ['raw-edited']);
  assert.deepEqual(skipped.map(({ mediaId, reason }) => [mediaId, reason]), [
    ['raw-plain', 'unedited'], ['jpg', 'notRaw'], ['mp4', 'video'], ['gone', 'missing'],
  ]);
  assert.ok(skipped.every((entry) => entry.message));
});

test('iPhone batch preserves selection order and removes duplicates', async () => {
  items.set('raw-edited-2', { id: 'raw-edited-2', name: 'E.ARW', mediaType: 'raw', raw: true });
  const { accepted } = await planIphoneBatch(['raw-edited-2', 'raw-edited', 'raw-edited-2'], {
    ...deps, isEdited: async () => true,
  });
  assert.deepEqual(accepted.map((item) => item.id), ['raw-edited-2', 'raw-edited']);
});

test('iPhone batch rejects empty, malformed and oversized requests', () => {
  assert.throws(() => normalizeBatchIds([]), TypeError);
  assert.throws(() => normalizeBatchIds('raw-edited'), TypeError);
  assert.throws(() => normalizeBatchIds([1]), TypeError);
  assert.throws(() => normalizeBatchIds(Array.from({ length: IPHONE_BATCH_LIMIT + 1 }, (_, i) => `id-${i}`)), /最多 50 張/u);
  assert.equal(normalizeBatchIds(Array.from({ length: IPHONE_BATCH_LIMIT }, (_, i) => `id-${i}`)).length, 50);
});

test('the library batch also takes unedited RAWs and JPEGs, still not videos', async () => {
  const { accepted, skipped } = await planIphoneBatch(['raw-edited', 'raw-plain', 'jpg', 'mp4'], { ...deps, includeUnedited: true });
  assert.deepEqual(accepted.map((item) => item.id), ['raw-edited', 'raw-plain', 'jpg']);
  assert.deepEqual(skipped.map(({ mediaId, reason }) => [mediaId, reason]), [['mp4', 'video']]);
});
