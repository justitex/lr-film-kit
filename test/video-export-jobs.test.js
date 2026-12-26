import assert from 'node:assert/strict';
import test from 'node:test';
import { VideoExportJobStore } from '../src/video-export-jobs.js';

test('persists FIFO video jobs with isolated mobile and original destinations', () => {
  const store = new VideoExportJobStore();
  const original = store.enqueue({ mediaId: 'media-video-01', mediaName: 'C0001.MP4', folder: '活動/20261007', mode: 'original' });
  const mobile = store.enqueue({ mediaId: 'media-video-01', mediaName: 'C0001.MP4', folder: '活動/20261007', mode: 'mobile' });
  assert.match(original.outputRelativePath, /_輸出\/原始/u);
  assert.match(mobile.outputRelativePath, /_輸出\/手機/u);
  assert.equal(store.claimNext().id, original.id);
  store.fail(original.id, new Error('offline'));
  assert.equal(store.retry(original.id).status, 'queued');
  assert.equal(store.cancel(original.id).status, 'canceled');
  assert.equal(store.claimNext().id, mobile.id);
  assert.throws(() => store.cancel(mobile.id), /queued/);
  store.close();
});

test('rejects unsafe video export requests', () => {
  const store = new VideoExportJobStore();
  assert.throws(() => store.enqueue({ mediaId: 'short', mediaName: 'x.MP4', mode: 'mobile' }), /mediaId/);
  assert.throws(() => store.enqueue({ mediaId: 'media-video-01', mediaName: 'x.MP4', mode: 'web' }), /mode/);
  assert.throws(() => store.enqueue({ mediaId: 'media-video-01', mediaName: 'x.MP4', folder: '../escape', mode: 'original' }), /safe relative/);
  store.close();
});
