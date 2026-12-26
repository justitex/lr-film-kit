import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ExportJobStore } from '../src/export-jobs.js';
import { ExportWorker, RawTherapeeExporter, exportResizeLayer } from '../src/export-worker.js';

const recipe = Object.freeze({
  photoId: 'photo-1', revision: 1, profile: 'FL3', exposure: 0, contrast: 0, saturation: 0,
});

test('full exports disable the 2048px base-profile resize', () => {
  assert.match(exportResizeLayer('full'), /Enabled=false/);
  assert.match(exportResizeLayer(2048), /Enabled=true/);
  assert.match(exportResizeLayer(2048), /Width=2048/);
});

test('worker processes jobs one at a time and preserves failures', async () => {
  const store = new ExportJobStore();
  const first = store.enqueue({ photoId: 'one', photoName: 'one', recipe, options: {} });
  const second = store.enqueue({ photoId: 'two', photoName: 'two', recipe, options: {} });
  let active = 0;
  let maximumActive = 0;
  const worker = new ExportWorker(store, async (job, jobStore) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    if (job.id === second.id) throw new Error('test failure');
    jobStore.complete(job.id, { outputBytes: 1, sha256: 'hash', engine: 'test', command: [] });
  });

  assert.equal(worker.kick(), true);
  assert.equal(worker.kick(), false);
  await worker.waitForIdle();
  assert.equal(maximumActive, 1);
  assert.equal(store.get(first.id).status, 'completed');
  assert.equal(store.get(second.id).status, 'failed');
  assert.equal(store.get(second.id).error, 'test failure');
  store.close();
});

test('recovers an atomically published output without rendering it again', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-export-recovery-'));
  const outputRoot = path.join(root, 'outputs');
  await mkdir(outputRoot);
  const store = new ExportJobStore();
  const queued = store.enqueue({ photoId: 'photo-1', photoName: 'one', recipe, options: {} });
  const running = store.claimNext();
  await writeFile(path.join(outputRoot, running.outputName), 'finished jpeg');
  const exporter = new RawTherapeeExporter({
    catalog: { get: () => ({ id: 'photo-1', raw: 'photo.ARW' }) },
    projectRoot: root,
    dataRoot: path.join(root, 'data'),
    outputRoot,
    executable: '/does/not/exist',
  });

  const completed = await exporter.process(running, store);
  assert.equal(completed.id, queued.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.outputBytes, 13);
  assert.equal(completed.sha256, '0302c816dc050078efa496e77f5cb75b74133e25a39d5ca423cc1ebd4b59cffb');
  store.close();
});
