import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_RECIPE, RecipeStore, SNAPSHOT_LIMIT, normalizeSnapshotName } from '../src/recipes.js';

test('snapshots: create, list newest first, delete, and keep the saved revision untouched', () => {
  const store = new RecipeStore();
  const first = store.createSnapshot('photo-a', ' 暖色版 ', { ...DEFAULT_RECIPE, exposure: 0.5 }, { now: new Date('2026-12-27T01:00:00Z') });
  const second = store.createSnapshot('photo-a', '黑白', { ...DEFAULT_RECIPE, profile: 'BW' }, { now: new Date('2026-12-27T02:00:00Z') });
  store.createSnapshot('photo-b', '別張', DEFAULT_RECIPE);
  assert.equal(first.name, '暖色版');
  const list = store.snapshots('photo-a');
  assert.deepEqual(list.map((item) => item.name), ['黑白', '暖色版']);
  assert.equal(list[1].recipe.exposure, 0.5);
  assert.equal(list[0].recipe.profile, 'BW');
  assert.equal(store.get('photo-a').revision, 0, 'a snapshot is not a saved version');
  assert.equal(store.deleteSnapshot('photo-b', second.id), false, 'another photo cannot delete it');
  assert.equal(store.deleteSnapshot('photo-a', second.id), true);
  assert.deepEqual(store.snapshots('photo-a').map((item) => item.name), ['暖色版']);
  store.close();
});

test('snapshots: names and recipes are validated, and each photo has a limit', () => {
  const store = new RecipeStore();
  assert.throws(() => normalizeSnapshotName('   '), /需要名稱/);
  assert.throws(() => normalizeSnapshotName('字'.repeat(41)), /最多 40/);
  assert.equal(normalizeSnapshotName('a\u0000b\n c'), 'a b c');
  assert.throws(() => store.createSnapshot('photo-a', 'bad', { ...DEFAULT_RECIPE, profile: 'XX' }), TypeError);
  for (let index = 0; index < SNAPSHOT_LIMIT; index += 1) store.createSnapshot('photo-a', `v${index}`, DEFAULT_RECIPE);
  assert.throws(() => store.createSnapshot('photo-a', 'one more', DEFAULT_RECIPE), RangeError);
  store.close();
});

test('snapshots move with the photo when its id is migrated', () => {
  const store = new RecipeStore();
  store.createSnapshot('old-id', '保留', { ...DEFAULT_RECIPE, exposure: 1 });
  store.migratePhotoIds([{ oldId: 'old-id', newId: 'new-id' }]);
  store.migratePhotoIds([{ oldId: 'old-id', newId: 'new-id' }]);
  const moved = store.snapshots('new-id');
  assert.equal(moved.length, 1, 'a second migration does not duplicate');
  assert.equal(moved[0].recipe.exposure, 1);
  store.close();
});
