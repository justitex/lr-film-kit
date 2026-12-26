import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NavigationCheckpointStore } from '../src/navigation-checkpoints.js';
import { SMART_COLLECTION_LIMIT, SmartCollectionStore } from '../src/smart-collections.js';

const fiveStarEdited = { camera: 'ILCE-7CR', editState: 'edited', rating: '5' };

test('create, list, rename and delete', () => {
  const store = new SmartCollectionStore();
  const created = store.create({ name: '  五星  已編 ', filters: fiveStarEdited });
  assert.match(created.id, /^[a-f0-9]{16}$/u);
  assert.equal(created.name, '五星 已編');
  assert.equal(created.filters.rating, '5');
  assert.equal(created.filters.query, '', 'unlisted filters are stored empty');
  assert.deepEqual(store.list().map((item) => item.id), [created.id]);
  const renamed = store.update(created.id, { name: '精選' });
  assert.equal(renamed.name, '精選');
  assert.deepEqual(renamed.filters, created.filters);
  assert.equal(store.update('0123456789abcdef', { name: 'x' }), null);
  assert.equal(store.delete(created.id), true);
  assert.equal(store.delete(created.id), false);
  assert.deepEqual(store.list(), []);
  store.close();
});

test('rejects empty, unknown and duplicate conditions', () => {
  const store = new SmartCollectionStore();
  assert.throws(() => store.create({ name: '空', filters: {} }), /沒有任何篩選條件/u);
  assert.throws(() => store.create({ name: '', filters: fiveStarEdited }), TypeError);
  assert.throws(() => store.create({ name: 'x'.repeat(41), filters: fiveStarEdited }), TypeError);
  assert.throws(() => store.create({ name: '壞', filters: { rating: '9' } }), /Invalid rating/u);
  assert.throws(() => store.create({ name: '壞', filters: [] }), TypeError);
  store.create({ name: '同名', filters: fiveStarEdited });
  assert.throws(() => store.create({ name: '同名', filters: { flag: 'pick' } }), /已有/u);
  assert.throws(() => store.delete('../../etc'), TypeError);
  store.close();
});

test('caps the number of collections', () => {
  const store = new SmartCollectionStore();
  for (let index = 0; index < SMART_COLLECTION_LIMIT; index += 1) store.create({ name: `c${index}`, filters: { flag: 'pick' } });
  assert.throws(() => store.create({ name: 'one more', filters: { flag: 'pick' } }), /最多/u);
  store.close();
});

test('shares navigation.sqlite with the checkpoints and survives a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-film-smart-'));
  const file = path.join(dir, 'navigation.sqlite');
  try {
    const checkpoints = new NavigationCheckpointStore(file);
    const store = new SmartCollectionStore(file);
    store.create({ name: '紅標', filters: { color: 'red' } });
    checkpoints.save('device-abc123', { flag: 'pick' });
    store.close();
    checkpoints.close();
    const reopened = new SmartCollectionStore(file);
    assert.deepEqual(reopened.list().map((item) => item.name), ['紅標']);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
