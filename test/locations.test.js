import assert from 'node:assert/strict';
import test from 'node:test';
import { LocationStore, normalizeLocation } from '../src/locations.js';

test('batch location annotations skip source and existing GPS unless overwrite is explicit', () => {
  const store = new LocationStore();
  const ids = ['media-0001', 'media-0002', 'media-0003'];
  const first = store.applyBatch(ids, {
    name: '大安區', precision: 'district', latitude: 25.0268, longitude: 121.5434,
  }, { protectedMediaIds: ['media-0001'] });
  assert.deepEqual(first.applied.map((item) => item.mediaId), ['media-0002', 'media-0003']);
  assert.deepEqual(first.skipped, [{ mediaId: 'media-0001', reason: 'source-gps' }]);

  const protectedUpdate = store.applyBatch(['media-0002'], {
    name: '大安森林公園站', precision: 'station', latitude: 25.0332, longitude: 121.5356,
  });
  assert.equal(protectedUpdate.applied.length, 0);
  assert.equal(protectedUpdate.skipped[0].reason, 'existing-location');

  const overwritten = store.applyBatch(['media-0001', 'media-0002'], {
    name: '大安森林公園站', precision: 'station', latitude: 25.0332, longitude: 121.5356,
  }, { overwriteExisting: true, protectedMediaIds: ['media-0001'] });
  assert.equal(overwritten.applied.length, 2);
  assert.equal(store.getMany(['media-0002']).get('media-0002').revision, 2);
  store.close();
});

test('validates coordinate, precision, and batch bounds', () => {
  assert.throws(() => normalizeLocation({ name: '', latitude: 0, longitude: 0 }), /location name/);
  assert.throws(() => normalizeLocation({ name: '台北', precision: 'street', latitude: 0, longitude: 0 }), /precision/);
  assert.throws(() => normalizeLocation({ name: '台北', latitude: 91, longitude: 0 }), /latitude/);
  const store = new LocationStore();
  assert.throws(() => store.applyBatch([], { name: '台北', latitude: 25, longitude: 121 }), /1–200/);
  store.close();
});
