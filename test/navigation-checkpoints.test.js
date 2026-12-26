import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationCheckpointStore, normalizeNavigation } from '../src/navigation-checkpoints.js';

test('persists an independent resumable navigation checkpoint for each device', () => {
  const store = new NavigationCheckpointStore();
  const phone = store.save('device-phone_01', {
    workflow: '活動', folder: '活動/20261007', format: 'ARW', camera: 'ILCE-7CR',
    editState: 'unedited', flag: 'pick', rating: '3', color: 'red', query: 'DSC', interval: '60',
    slice: '2026-10-07T01:00:00.000Z', selectedMediaId: 'media-one',
  });
  const tablet = store.save('device-tablet_02', { folder: '隨手拍/2026 09-10', selectedMediaId: 'media-two' });

  assert.equal(phone.revision, 1);
  assert.equal(store.get('device-phone_01').selectedMediaId, 'media-one');
  assert.equal(store.get('device-phone_01').editState, 'unedited');
  assert.equal(tablet.folder, '隨手拍/2026 09-10');
  assert.equal(tablet.query, '');

  const updated = store.save('device-phone_01', { folder: '活動/20261008', selectedMediaId: null });
  assert.equal(updated.revision, 2);
  assert.equal(updated.selectedMediaId, null);
  assert.equal(store.get('device-tablet_02').selectedMediaId, 'media-two');
  store.close();
});

test('rejects unsafe checkpoint identifiers and oversized navigation values', () => {
  const store = new NavigationCheckpointStore();
  assert.throws(() => store.get('../escape'), /Invalid device ID/);
  assert.throws(() => store.save('device-valid_01', { query: 'x'.repeat(513) }), /query is too long/);
  assert.throws(() => normalizeNavigation([]), /must be an object/);
  store.close();
});
