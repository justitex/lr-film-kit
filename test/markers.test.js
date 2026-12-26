import assert from 'node:assert/strict';
import test from 'node:test';
import { MarkerConflictError, MarkerStore } from '../src/markers.js';

const base = {
  mediaId: 'media-0001',
  deviceId: 'device-0001',
  clientCreatedAt: '2026-10-07T08:00:00.000Z',
};

test('applies independent marker fields and deduplicates operation IDs', () => {
  const store = new MarkerStore();
  const pick = store.apply({ ...base, operationId: 'operation-pick-1', field: 'flag', baseVersion: 0, value: 'pick' });
  const rating = store.apply({ ...base, operationId: 'operation-rate-1', field: 'rating', baseVersion: 0, value: 5 });
  assert.equal(pick.marker.flag, 'pick');
  assert.equal(rating.marker.flag, 'pick');
  assert.equal(rating.marker.rating, 5);
  assert.deepEqual(rating.marker.versions, { flag: 1, rating: 1, color: 0 });
  const duplicate = store.apply({ ...base, operationId: 'operation-rate-1', field: 'rating', baseVersion: 0, value: 5 });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.marker.versions.rating, 1);
  assert.deepEqual(store.matchingIds({ flag: 'pick', minimumRating: 4 }), ['media-0001']);
  assert.deepEqual(store.matchingIds({ color: 'red' }), []);
  store.close();
});

test('reports same-field divergence without trusting client time', () => {
  const store = new MarkerStore();
  store.apply({ ...base, operationId: 'operation-pick-1', field: 'flag', baseVersion: 0, value: 'pick' });
  assert.throws(() => store.apply({
    ...base,
    deviceId: 'device-0002',
    operationId: 'operation-reject-2',
    clientCreatedAt: '2035-01-01T00:00:00.000Z',
    field: 'flag', baseVersion: 0, value: 'reject',
  }), (error) => {
    assert.ok(error instanceof MarkerConflictError);
    assert.equal(error.result.currentValue, 'pick');
    assert.equal(error.result.currentVersion, 1);
    return true;
  });
  assert.equal(store.get('media-0001').flag, 'pick');
  assert.equal(store.conflicts().length, 1);
  assert.throws(() => store.apply({
    ...base,
    deviceId: 'device-0002',
    operationId: 'operation-reject-2',
    field: 'flag', baseVersion: 0, value: 'reject',
  }), MarkerConflictError);
  assert.equal(store.conflicts().length, 1);
  store.close();
});

test('resolves conflicts explicitly with server or local intent', () => {
  const store = new MarkerStore();
  store.apply({ ...base, operationId: 'operation-color-1', field: 'color', baseVersion: 0, value: 'blue' });
  assert.throws(() => store.apply({
    ...base, operationId: 'operation-color-2', deviceId: 'device-0002',
    field: 'color', baseVersion: 0, value: 'yellow',
  }), MarkerConflictError);
  const kept = store.resolveConflict('operation-color-2', {
    resolutionId: 'resolution-server-1', deviceId: 'device-0002', choice: 'server',
  });
  assert.equal(kept.marker.color, 'blue');
  assert.equal(store.conflicts().length, 0);

  store.apply({ ...base, operationId: 'operation-color-3', field: 'color', baseVersion: 1, value: 'green' });
  assert.throws(() => store.apply({
    ...base, operationId: 'operation-color-4', deviceId: 'device-0002',
    field: 'color', baseVersion: 1, value: 'purple',
  }), MarkerConflictError);
  const local = store.resolveConflict('operation-color-4', {
    resolutionId: 'resolution-local-01', deviceId: 'device-0002', choice: 'local',
  });
  assert.equal(local.marker.color, 'purple');
  assert.equal(local.marker.versions.color, 3);
  store.close();
});

test('validates marker domains and returns defaults for unseen media', () => {
  const store = new MarkerStore();
  assert.deepEqual(store.get('media-0009'), {
    mediaId: 'media-0009', flag: 'none', rating: 0, color: 'none',
    versions: { flag: 0, rating: 0, color: 0 }, updatedAt: null,
  });
  assert.throws(() => store.apply({ ...base, operationId: 'operation-bad-01', field: 'rating', baseVersion: 0, value: 6 }));
  assert.throws(() => store.apply({ ...base, operationId: 'operation-bad-02', field: 'flag', baseVersion: 0, value: 'delete' }));
  store.close();
});

test('requires a second reject review, quarantines for 30 days, and restores without deleting', () => {
  const store = new MarkerStore();
  const rejected = store.apply({
    ...base, operationId: 'operation-reject-1', field: 'flag', baseVersion: 0, value: 'reject',
  });
  assert.equal(rejected.marker.flag, 'reject');
  assert.equal(store.rejectReview('media-0001').status, 'pending_review');

  const quarantinedAt = new Date('2026-10-07T12:00:00.000Z');
  const quarantined = store.quarantineReject('media-0001', {
    eventId: 'quarantine-event-1', deviceId: 'device-0001',
  }, quarantinedAt);
  assert.equal(quarantined.rejectReview.status, 'quarantined');
  assert.equal(quarantined.rejectReview.deleteEligibleAt, '2026-11-06T12:00:00.000Z');
  assert.equal(store.get('media-0001').flag, 'reject');
  assert.equal(store.listRejectReviews('eligible', new Date('2026-11-06T11:59:59.999Z')).length, 0);
  assert.equal(store.listRejectReviews('eligible', new Date('2026-11-06T12:00:00.000Z')).length, 1);

  const restored = store.restoreReject('media-0001', {
    eventId: 'restore-event-0001', deviceId: 'device-0001',
  }, new Date('2026-10-08T12:00:00.000Z'));
  assert.equal(restored.marker.flag, 'none');
  assert.equal(restored.marker.versions.flag, 2);
  assert.equal(restored.rejectReview.status, 'restored');
  assert.equal(store.listRejectReviews('eligible', new Date('2027-01-01T00:00:00.000Z')).length, 0);
  store.close();
});

test('does not quarantine an item that has not passed first-stage reject marking', () => {
  const store = new MarkerStore();
  assert.throws(() => store.quarantineReject('media-0001', {
    eventId: 'quarantine-event-2', deviceId: 'device-0001',
  }), /pending review/);
  assert.equal(store.rejectReview('media-0001'), null);
  store.close();
});

test('discard flags, quarantines and hides in one step, and can be restored', async () => {
  const { MarkerStore } = await import('../src/markers.js');
  const store = new MarkerStore(':memory:');
  const first = store.discard('photo-aaaa', { eventId: 'discard-0001', deviceId: 'device-0001' });
  assert.equal(first.marker.flag, 'reject');
  assert.equal(first.rejectReview.status, 'quarantined');
  assert.ok(first.rejectReview.deleteEligibleAt);
  assert.deepEqual(store.quarantinedIds(), ['photo-aaaa']);
  // Idempotent per event and harmless when already quarantined.
  assert.equal(store.discard('photo-aaaa', { eventId: 'discard-0001', deviceId: 'device-0001' }).duplicate, true);
  assert.equal(store.discard('photo-aaaa', { eventId: 'discard-0002', deviceId: 'device-0001' }).rejectReview.status, 'quarantined');
  // A pending reject is quarantined without a second flag change.
  store.apply({ operationId: 'op-bbbbbbbb', mediaId: 'photo-bbbb', deviceId: 'device-0001', field: 'flag', value: 'reject', baseVersion: 0 });
  const second = store.discard('photo-bbbb', { eventId: 'discard-0003', deviceId: 'device-0001' });
  assert.equal(second.marker.versions.flag, 1);
  assert.deepEqual(store.quarantinedIds(), ['photo-aaaa', 'photo-bbbb']);
  const restored = store.restoreReject('photo-aaaa', { eventId: 'restore-0001', deviceId: 'device-0001' });
  assert.equal(restored.marker.flag, 'none');
  assert.deepEqual(store.quarantinedIds(), ['photo-bbbb']);
  store.close();
});
