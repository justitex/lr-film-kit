import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  normalizeSimilarityJobRequest, SimilarityAnalysisWorker, SimilarityJobStore,
} from '../src/similarity-jobs.js';

test('normalizes safe similarity job scopes and rejects ambiguous input', () => {
  assert.deepEqual(normalizeSimilarityJobRequest({ mediaIds: ['b', 'a', 'b'] }), {
    folder: null, mediaIds: ['b', 'a'], includeSubfolders: false, visual: true,
  });
  assert.deepEqual(normalizeSimilarityJobRequest({ folder: 'event', maximumGapSeconds: 8 }), {
    folder: 'event', mediaIds: null, includeSubfolders: false, visual: true, maximumGapSeconds: 8,
  });
  assert.equal(normalizeSimilarityJobRequest({ folder: '活動/日期', includeSubfolders: true }).folder, '活動/日期');
  assert.throws(() => normalizeSimilarityJobRequest({}));
  assert.throws(() => normalizeSimilarityJobRequest({ folder: 'event', mediaIds: ['a'] }));
  assert.throws(() => normalizeSimilarityJobRequest({ folder: '../escape' }));
  assert.throws(() => normalizeSimilarityJobRequest({ mediaIds: [] }));
  assert.throws(() => normalizeSimilarityJobRequest({ mediaIds: ['bad/id'] }));
});

test('persists progress, deduplicates active requests, and supports pause resume cancel', () => {
  const store = new SimilarityJobStore();
  const first = store.enqueue({ mediaIds: ['one', 'two'] });
  assert.equal(store.enqueue({ mediaIds: ['one', 'two'] }).id, first.id);
  const running = store.claimNext();
  store.setPlan(running.id, 2);
  store.setProgress(running.id, 1, 'one');
  assert.equal(store.pause(running.id).pauseRequested, true);
  assert.equal(store.directive(running.id), 'pause');
  assert.equal(store.settleDirective(running.id, 'pause').status, 'paused');
  assert.equal(store.resume(running.id).status, 'queued');
  store.claimNext();
  assert.equal(store.cancel(running.id).cancelRequested, true);
  assert.equal(store.settleDirective(running.id, 'cancel').status, 'canceled');
  assert.notEqual(store.enqueue({ mediaIds: ['one', 'two'] }).id, first.id);
  store.close();
});

test('requeues an interrupted running job after reopening its database', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-similarity-jobs-'));
  const databasePath = path.join(root, 'similarity-jobs.sqlite');
  let store = new SimilarityJobStore(databasePath);
  const job = store.enqueue({ folder: 'event' });
  store.claimNext();
  store.setPlan(job.id, 8);
  store.setProgress(job.id, 3, 'photo-three');
  store.close();
  store = new SimilarityJobStore(databasePath);
  assert.equal(store.get(job.id).status, 'queued');
  assert.equal(store.get(job.id).completedUnits, 0);
  assert.match(store.get(job.id).error, /安全重新排隊/);
  store.close();
});

test('worker processes one job at a time and pauses at a cooperative boundary', async () => {
  const store = new SimilarityJobStore();
  const first = store.enqueue({ mediaIds: ['one'] });
  const second = store.enqueue({ mediaIds: ['two'] });
  let active = 0;
  let maximumActive = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const worker = new SimilarityAnalysisWorker(store, async (job, controls) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    controls.setPlan(1);
    if (job.id === first.id) await gate;
    controls.setProgress(1, job.request.mediaIds[0]);
    active -= 1;
    return { job: job.id };
  });
  worker.kick();
  await new Promise((resolve) => setImmediate(resolve));
  store.pause(first.id);
  release();
  await worker.waitForIdle();
  assert.equal(maximumActive, 1);
  assert.equal(store.get(first.id).status, 'paused');
  assert.equal(store.get(second.id).status, 'completed');
  assert.deepEqual(store.get(second.id).result, { job: second.id });
  store.close();
});

test('worker leaves retryable source failures queued without a busy retry loop', async () => {
  const store = new SimilarityJobStore();
  const first = store.enqueue({ mediaIds: ['one'] });
  const second = store.enqueue({ mediaIds: ['two'] });
  let attempts = 0;
  const worker = new SimilarityAnalysisWorker(store, async () => {
    attempts += 1;
    const error = new Error('相片來源目前離線或尚未掛載');
    error.retryable = true;
    throw error;
  });
  worker.kick();
  await worker.waitForIdle();
  assert.equal(attempts, 1);
  assert.equal(store.get(first.id).status, 'queued');
  assert.match(store.get(first.id).error, /離線/);
  assert.equal(store.get(second.id).status, 'queued');
  store.close();
});
