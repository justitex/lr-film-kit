import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IphoneExportJobStore, iphoneContentKey } from '../src/iphone-export-jobs.js';

const base = Object.freeze({
  mediaId: 'photo_123456', mediaName: 'DSC0001.ARW', folder: '隨手拍/2026 09-10',
  sourceFormat: 'ARW', sourceIdentity: '1:2:3:4',
  recipe: { revision: 2, profile: 'FL3' },
  location: { latitude: 25.0332, longitude: 121.5356, source: 'lr-film-approved' },
});

test('reuses identical iPhone content and versions changed content', () => {
  const store = new IphoneExportJobStore();
  const first = store.enqueue(base);
  const same = store.enqueue(base);
  const sameNewRevision = store.enqueue({ ...base, recipe: { revision: 3, profile: 'FL3' } });
  const changed = store.enqueue({ ...base, recipe: { revision: 3, profile: 'FL3', exposure: 0.3 } });
  const smoothed = store.enqueue({ ...base, recipe: { revision: 4, profile: 'FL3', skinSmoothing: 45 } });
  assert.equal(same.id, first.id);
  assert.equal(sameNewRevision.id, first.id);
  assert.match(first.outputRelativePath, /DSC0001__ARW__iPhone\.jpg$/u);
  assert.match(changed.outputRelativePath, /DSC0001__ARW__iPhone__v2\.jpg$/u);
  assert.notEqual(changed.contentKey, first.contentKey);
  assert.notEqual(smoothed.contentKey, first.contentKey);
  store.close();
});

test('Apple-compatible EXIF is part of the iPhone output identity', () => {
  const key = iphoneContentKey(base);
  const legacyKey = createHash('sha256').update(JSON.stringify({
    schemaVersion: 1, mediaId: base.mediaId, sourceIdentity: base.sourceIdentity,
    recipe: { profile: 'FL3' },
    location: { latitude: 25.0332, longitude: 121.5356 },
    output: { format: 'JPEG', longEdge: 2560, quality: 85, colorSpace: 'sRGB' },
  })).digest('hex');
  assert.notEqual(key, legacyKey);
});

test('selected body-smoothing areas are part of the iPhone output identity', () => {
  const faceOnly = iphoneContentKey({
    ...base, recipe: { profile: 'FL3', skinSmoothing: 45, skinSmoothingAreas: ['face'] },
  });
  const faceAndArms = iphoneContentKey({
    ...base, recipe: { profile: 'FL3', skinSmoothing: 45, skinSmoothingAreas: ['face', 'arms'] },
  });
  assert.notEqual(faceOnly, faceAndArms);
});

test('iPhone TTL starts when the worker claims the job and cleaned jobs can retry', () => {
  const store = new IphoneExportJobStore();
  const queued = store.enqueue(base);
  const running = store.claimNext();
  assert.equal(running.id, queued.id);
  const completed = store.complete(running.id, {
    sourceBytes: 10, outputBytes: 8, sourceSha256: 'source', outputSha256: 'output',
    engine: 'test', command: ['test'],
  });
  assert.equal(new Date(completed.expiresAt).getTime() - new Date(completed.startedAt).getTime(), 7 * 24 * 60 * 60 * 1000);
  assert.deepEqual(store.expired(new Date(completed.expiresAt)).map((job) => job.id), [completed.id]);
  store.markCleaned(completed.id);
  assert.equal(store.retry(completed.id).status, 'queued');
  store.close();
});

test('requeues an interrupted running iPhone job after service restart', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-iphone-restart-'));
  const databasePath = path.join(root, 'jobs.sqlite');
  context.after(() => rm(root, { recursive: true, force: true }));
  let store = new IphoneExportJobStore(databasePath);
  const queued = store.enqueue(base);
  assert.equal(store.claimNext().status, 'running');
  store.close();

  store = new IphoneExportJobStore(databasePath);
  const recovered = store.get(queued.id);
  assert.equal(recovered.status, 'queued');
  assert.equal(recovered.startedAt, null);
  assert.match(recovered.error, /重新排隊/u);
  store.close();
});

test('every rendering field of the recipe is part of the iPhone output identity', () => {
  const key = (recipe) => iphoneContentKey({ ...base, recipe: { profile: 'FL3', ...recipe } });
  const plain = key({});
  assert.equal(key({ revision: 9 }), plain, 'revision alone must not force a new export');
  assert.equal(key({ hslLuminance: [0, 0, 0, 0, 0, 0, 0, 0] }), plain, 'defaults hash like missing fields');
  for (const change of [
    { whiteBalance: 'custom', temperature: 5200, tint: 8 },
    { hslLuminance: [0, 0, 0, 0, 0, -40, 0, 0] },
    { hslHue: [10, 0, 0, 0, 0, 0, 0, 0] },
    { vibrance: 20 },
    { cropEnabled: true, cropLeft: 0.1 },
    { straighten: 2 },
    { highlights: -30 },
    { noiseLuminance: 20 },
    { gradeShadowSat: 30, gradeShadowHue: 200 },
  ]) assert.notEqual(key(change), plain, JSON.stringify(change));
});
