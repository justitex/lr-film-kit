import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { exifLocalTimestamp, inputLocalTimestamp, wallClockToUtc } from '../src/capture-time.js';
import { Catalog } from '../src/catalog.js';
import { iphoneContentKey } from '../src/iphone-export-jobs.js';
import { writeAndVerifyPhotoMetadata } from '../src/photo-export-metadata.js';
import { planTimeCorrection } from '../src/time-correction-plan.js';
import { TimeCorrectionStore } from '../src/time-corrections.js';

const execFileAsync = promisify(execFile);

test('capture clock helpers round-trip a wall-clock time in its zone', () => {
  const utc = '2026-11-20T07:54:50.000Z';
  assert.equal(inputLocalTimestamp(utc, 'Asia/Taipei'), '2026-11-20T15:54:50');
  assert.equal(exifLocalTimestamp(utc, '+08:00'), '2026:11:20 15:54:50');
  assert.equal(wallClockToUtc('2026-11-20T15:54:50', 'Asia/Taipei').toISOString(), utc);
  assert.equal(wallClockToUtc('2026-07-01T12:00', 'America/New_York').toISOString(), '2026-07-01T16:00:00.000Z');
  assert.throws(() => wallClockToUtc('2026-02-30T10:00:00', 'Asia/Taipei'), /有效/u);
  assert.throws(() => wallClockToUtc('15:54', 'Asia/Taipei'), /格式/u);
  assert.equal(inputLocalTimestamp(null, 'Asia/Taipei'), null);
});

function catalogWith(rows) {
  const catalog = new Catalog('/nonexistent-library', { databasePath: ':memory:' });
  const insert = catalog.db.prepare(`
    INSERT INTO photos (root_key, id, capture_group_id, name, stem, folder, relative_path, media_type, extension, seen_generation)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'raw', '.arw', 'g')
  `);
  for (const row of rows) {
    insert.run(catalog.rootKey, row.id, row.id, `${row.id}.ARW`, row.id, row.folder ?? 'shoot', `${row.folder ?? 'shoot'}/${row.id}.ARW`);
    catalog.recordCaptureMetadata(row.id, {
      capturedAt: row.at ?? null, timezone: 'Asia/Taipei', cameraModel: row.model ?? null, source: 'DateTimeOriginal',
    });
  }
  return catalog;
}

test('catalog shows camera time plus correction and keeps it through re-indexing', () => {
  const catalog = catalogWith([{ id: 'photo-aaaa', at: '2026-11-20T07:54:50.000Z', model: 'ILCE-7CM2' }]);
  catalog.setCaptureOffsets([['photo-aaaa', 192]]);
  assert.equal(catalog.get('photo-aaaa').capturedAt, '2026-11-20T07:58:02.000Z');
  assert.equal(catalog.get('photo-aaaa').capturedAtCamera, '2026-11-20T07:54:50.000Z');
  catalog.recordCaptureMetadata('photo-aaaa', { capturedAt: '2026-11-20T07:54:50.000Z', cameraModel: 'ILCE-7CM2' });
  assert.equal(catalog.get('photo-aaaa').capturedAt, '2026-11-20T07:58:02.000Z', 're-index keeps the correction');
  assert.equal(catalog.syncCaptureOffsets(new Map()), 1);
  assert.equal(catalog.get('photo-aaaa').capturedAt, '2026-11-20T07:54:50.000Z');
  catalog.close();
});

test('plan: phone time in the reference photo sets the offset for that camera only', () => {
  const catalog = catalogWith([
    { id: 'ref-photo1', at: '2026-11-20T07:54:50.000Z', model: 'ILCE-7CM2' },
    { id: 'm2-photo02', at: '2026-11-20T08:10:00.000Z', model: 'ILCE-7CM2' },
    { id: 'cr-photo01', at: '2026-11-20T08:00:00.000Z', model: 'ILCE-7CR' },
    { id: 'notime-001', at: null, model: 'ILCE-7CM2' },
    { id: 'elsewhere1', at: '2026-11-20T08:00:00.000Z', model: 'ILCE-7CM2', folder: 'other' },
  ]);
  // The phone in the photo read 15:58:02 while the camera recorded 15:54:50.
  const plan = planTimeCorrection({ referenceMediaId: 'ref-photo1', referenceTime: '2026-11-20T15:58:02' }, { catalog });
  assert.equal(plan.offsetSeconds, 192);
  assert.deepEqual(plan.mediaIds, ['ref-photo1', 'm2-photo02']);
  assert.deepEqual(plan.skipped, { otherCamera: 1, noTime: 1 });
  assert.equal(plan.reference.cameraTime, '2026-11-20T15:54:50');
  assert.deepEqual(plan.range, {
    firstBefore: '2026-11-20T15:54:50', firstAfter: '2026-11-20T15:58:02',
    lastBefore: '2026-11-20T16:10:00', lastAfter: '2026-11-20T16:13:12',
  });

  const typed = planTimeCorrection({
    referenceMediaId: 'ref-photo1', offsetSeconds: -60, scope: 'selection', mediaIds: ['cr-photo01', 'elsewhere1'],
  }, { catalog });
  assert.deepEqual(typed.mediaIds.sort(), ['elsewhere1', 'ref-photo1'], 'selection: same camera, any folder');
  assert.equal(typed.skipped.otherCamera, 1);
  assert.throws(() => planTimeCorrection({ referenceMediaId: 'ref-photo1', offsetSeconds: 1.5 }, { catalog }), /整數秒/u);
  assert.throws(() => planTimeCorrection({ referenceMediaId: 'nope-nope-1', offsetSeconds: 1 }, { catalog }), RangeError);
  assert.throws(() => planTimeCorrection({ referenceMediaId: 'notime-001', offsetSeconds: 1 }, { catalog }), /沒有拍攝時間/u);
  catalog.close();
});

test('a newer batch replaces the offset, and undo restores only what is still its own', () => {
  const store = new TimeCorrectionStore();
  const first = store.applyBatch({ mediaIds: ['photo-aaaa', 'photo-bbbb'], offsetSeconds: 100, cameraModel: 'M' });
  const second = store.applyBatch({ mediaIds: ['photo-bbbb'], offsetSeconds: 200, cameraModel: 'M' });
  assert.deepEqual([...store.all()].sort(), [['photo-aaaa', 100], ['photo-bbbb', 200]], 'replaced, not added');

  const undoFirst = store.undo(first.id);
  assert.deepEqual(undoFirst.restored, ['photo-aaaa']);
  assert.deepEqual(undoFirst.kept, ['photo-bbbb'], 'the later batch owns photo-bbbb');
  assert.deepEqual([...store.all()], [['photo-bbbb', 200]]);
  assert.throws(() => store.undo(first.id), /已經撤銷/u);

  const undoSecond = store.undo(second.id);
  assert.deepEqual(undoSecond.restored, ['photo-bbbb']);
  assert.deepEqual([...store.all()], [['photo-bbbb', 100]], 'back to what the second batch replaced');

  const cleared = store.applyBatch({ mediaIds: ['photo-bbbb'], offsetSeconds: 0 });
  assert.equal(store.all().size, 0);
  store.undo(cleared.id);
  assert.deepEqual([...store.all()], [['photo-bbbb', 100]], 'clearing can be undone');
  assert.equal(store.batches(5).length, 3);
  assert.throws(() => store.applyBatch({ mediaIds: ['photo-aaaa'], offsetSeconds: 1e12 }), /±20 年/u);
  store.close();
});

test('media id migrations carry corrections to the new id', () => {
  const store = new TimeCorrectionStore();
  store.applyBatch({ mediaIds: ['old-id-0001'], offsetSeconds: 30 });
  store.migrateMediaIds([{ oldId: 'old-id-0001', newId: 'new-id-0001' }]);
  assert.deepEqual([...store.all()], [['new-id-0001', 30]]);
  store.close();
});

test('iPhone reuse key changes only when a correction exists', () => {
  const base = { mediaId: 'photo-aaaa', sourceIdentity: 'id', recipe: null, location: null };
  assert.equal(iphoneContentKey(base), iphoneContentKey({ ...base, captureOffsetSeconds: 0 }));
  assert.notEqual(iphoneContentKey(base), iphoneContentKey({ ...base, captureOffsetSeconds: 192 }));
});

test('exported JPEG carries the corrected capture time', async (context) => {
  const ffmpeg = '/opt/homebrew/bin/ffmpeg';
  const exiftool = '/opt/homebrew/bin/exiftool';
  try { await stat(ffmpeg); await stat(exiftool); } catch { context.skip('ffmpeg or exiftool unavailable'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-time-fix-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.jpg');
  const output = path.join(root, 'output.jpg');
  await execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'color=c=gray:s=320x200', '-frames:v', '1', '-y', source]);
  await execFileAsync(exiftool, ['-overwrite_original', '-DateTimeOriginal=2026:11:20 15:54:50',
    '-CreateDate=2026:11:20 15:54:50', '-OffsetTimeOriginal=+08:00', '-Make=SONY', '-Model=ILCE-7CM2', source]);
  await copyFile(source, output);
  const metadata = await writeAndVerifyPhotoMetadata(exiftool, source, output, null, null, execFileAsync, {
    correctedCaptureTime: '2026:11:20 15:58:02', captureTimezone: 'Asia/Taipei',
  });
  assert.equal(metadata.DateTimeOriginal, '2026:11:20 15:58:02');
  assert.equal(metadata.CreateDate, '2026:11:20 15:58:02');
  assert.equal(metadata.OffsetTimeOriginal, '+08:00');
  assert.equal(metadata.Model, 'ILCE-7CM2');
});

test('panel parses typed offsets and words them by camera fast/slow', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function parseTimeOffset(');
  const end = source.indexOf('function timeReferenceId(');
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end), context);
  const parse = (text) => vm.runInContext(`parseTimeOffset(${JSON.stringify(text)})`, context);
  assert.equal(parse('+0:03:12'), 192);
  assert.equal(parse('3:12'), 192);
  assert.equal(parse('-1:00:00'), -3600);
  assert.equal(parse('－192'), -192);
  assert.equal(parse('+192秒'), 192);
  assert.equal(parse('26:00:00'), 93600);
  assert.throws(() => parse('1:75'));
  assert.throws(() => parse('abc'));
  const describe = (n) => vm.runInContext(`describeTimeOffset(${n})`, context);
  assert.match(describe(192), /^相機慢 3 分 12 秒/u);
  assert.match(describe(-3600), /^相機快 1 小時/u);
  assert.equal(describe(0), '不調整');
});
