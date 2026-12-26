import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_NAME_TEMPLATE, ExportJobStore, exportOutputName, normalizeExportOptions,
} from '../src/export-jobs.js';

const recipe = Object.freeze({
  photoId: 'photo-1', revision: 2, profile: 'FL3', exposure: 0.5, contrast: 4, saturation: -2,
});

test('validates bounded export options', () => {
  const defaults = { stripLocation: false, nameTemplate: DEFAULT_NAME_TEMPLATE };
  assert.deepEqual(normalizeExportOptions({ size: 2048, quality: 90 }), { size: 2048, quality: 90, ...defaults });
  assert.deepEqual(normalizeExportOptions({}), { size: 'full', quality: 95, ...defaults });
  for (const size of [1080, 2560, 3840]) assert.equal(normalizeExportOptions({ size }).size, size);
  assert.throws(() => normalizeExportOptions({ size: 800 }));
  assert.throws(() => normalizeExportOptions({ size: '2048' }));
  assert.throws(() => normalizeExportOptions({ quality: 101 }));
  assert.equal(normalizeExportOptions({ stripLocation: true }).stripLocation, true);
  assert.throws(() => normalizeExportOptions({ stripLocation: 'yes' }));
  assert.equal(normalizeExportOptions({ nameTemplate: '  {date}_{name}  ' }).nameTemplate, '{date}_{name}');
  assert.equal(normalizeExportOptions({ nameTemplate: '' }).nameTemplate, DEFAULT_NAME_TEMPLATE);
  assert.throws(() => normalizeExportOptions({ nameTemplate: '{seq}' }), /不認得/u);
  assert.throws(() => normalizeExportOptions({ nameTemplate: '{name' }), /成對/u);
  assert.throws(() => normalizeExportOptions({ nameTemplate: 'x'.repeat(81) }));
});

test('output names follow the template and stay unique and path-safe', () => {
  const id = '1234abcd-0000-0000-0000-000000000000';
  const base = {
    photoName: 'DSC0001.ARW', capturedAt: '2026-11-20T07:54:50.000Z', captureTimezone: 'Asia/Taipei', recipe, id,
  };
  assert.equal(exportOutputName(DEFAULT_NAME_TEMPLATE, base), 'DSC0001-FL3-r2-1234abcd.jpg');
  assert.equal(exportOutputName('{date}_{time}_{name}', base), '20261120_155450_DSC0001-1234abcd.jpg',
    'UTC capture time is shown on the camera clock');
  assert.equal(exportOutputName('{date}_{time}', { ...base, captureTimezone: '+08:00' }), '20261120_155450-1234abcd.jpg');
  assert.equal(exportOutputName('{date}_{time}', { ...base, captureTimezone: 'America/New_York' }), '20261120_025450-1234abcd.jpg');
  assert.equal(exportOutputName('{date}-{name}', { ...base, capturedAt: null }), 'DSC0001-1234abcd.jpg');
  assert.equal(exportOutputName('a/b\\c:{name}', base), 'a-b-c-DSC0001-1234abcd.jpg');
  assert.equal(exportOutputName('{date}', { ...base, capturedAt: null }), 'photo-1234abcd.jpg');
});

test('runs jobs in FIFO order and records an auditable completion', () => {
  const store = new ExportJobStore();
  const first = store.enqueue({ photoId: 'photo-1', photoName: 'DSC/0001', recipe, options: {} });
  const second = store.enqueue({ photoId: 'photo-2', photoName: 'DSC0002', recipe, options: { size: 2048 } });
  assert.equal(first.outputName.includes('/'), false);
  assert.equal(store.claimNext().id, first.id);
  assert.equal(store.get(first.id).attempts, 1);
  store.complete(first.id, {
    outputBytes: 123, sha256: 'abc', engine: 'RawTherapee 5.13', command: ['rawtherapee-cli', '-q'],
  });
  assert.equal(store.get(first.id).status, 'completed');
  assert.equal(store.claimNext().id, second.id);
  store.close();
});

test('requeues interrupted jobs and supports failed retry and queued cancel', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-jobs-'));
  const databasePath = path.join(root, 'jobs.sqlite');
  let store = new ExportJobStore(databasePath);
  const interrupted = store.enqueue({ photoId: 'photo-1', photoName: 'one', recipe, options: {} });
  store.claimNext();
  store.close();

  store = new ExportJobStore(databasePath);
  assert.equal(store.get(interrupted.id).status, 'queued');
  store.claimNext();
  store.fail(interrupted.id, new Error('NAS offline'));
  assert.equal(store.retry(interrupted.id).status, 'queued');
  assert.equal(store.cancel(interrupted.id).status, 'canceled');
  assert.throws(() => store.retry(interrupted.id));
  store.close();
});

test('moves legacy job references to migrated media IDs', () => {
  const store = new ExportJobStore();
  const job = store.enqueue({ photoId: 'legacy-group', photoName: 'one', recipe, options: {} });
  assert.equal(store.migratePhotoIds([{ oldId: 'legacy-group', newId: 'raw-asset' }]), 1);
  assert.equal(store.get(job.id).photoId, 'raw-asset');
  store.close();
});
