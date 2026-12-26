import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PortabilityJobStore } from '../src/portability-jobs.js';

test('persists portability jobs and requires explicit source inclusion', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-portable-jobs-'));
  const databasePath = path.join(root, 'portability.sqlite');
  let store = new PortabilityJobStore(databasePath);
  assert.throws(() => store.enqueue({ folder: 'event/20261007' }), /explicitly true/);
  const job = store.enqueue({ folder: 'event/20261007', includeSourceFiles: true });
  assert.equal(job.status, 'queued');
  assert.match(job.outputName, /^lr-film-20261007-[a-f0-9]{8}\.zip$/u);
  store.claimNext();
  store.setEstimate(job.id, { assetCount: 3, estimatedSourceBytes: 1200 });
  store.setProgress(job.id, { copiedBytes: 400, fileCount: 2 });
  assert.equal(store.get(job.id).copiedBytes, 400);
  store.close();

  store = new PortabilityJobStore(databasePath);
  assert.equal(store.get(job.id).status, 'queued');
  store.claimNext();
  store.fail(job.id, new Error('NAS offline'));
  assert.equal(store.retry(job.id).status, 'queued');
  assert.equal(store.cancel(job.id).status, 'canceled');
  store.close();
});
