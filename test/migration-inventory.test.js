import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildMigrationInventory, compareMigrationInventories,
  validateMigrationInventory } from '../src/migration-inventory.js';

function sha(value) { return createHash('sha256').update(value).digest('hex'); }

function inventory(label, records) {
  return {
    schemaVersion: 1, label, counts: {
      files: records.length, totalBytes: records.reduce((sum, file) => sum + file.bytes, 0),
    }, files: records,
  };
}

function file(relativePath, body) {
  return { relativePath, extension: path.extname(relativePath).slice(1).toUpperCase(),
    bytes: Buffer.byteLength(body), sha256: sha(body) };
}

test('builds a read-only migration inventory without following symlinks', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-inventory-'));
  const album = path.join(root, 'album');
  await mkdir(album);
  await writeFile(path.join(album, 'one.ARW'), 'raw-one');
  await writeFile(path.join(album, 'two.JPG'), 'jpeg-two');
  await writeFile(path.join(album, 'notes.txt'), 'not-media');
  await symlink('/tmp', path.join(root, 'escape'));
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await buildMigrationInventory(root, { label: 'Lightroom download' });
  assert.equal(result.counts.files, 2);
  assert.equal(result.counts.totalBytes, 15);
  assert.deepEqual(result.counts.byExtension, { ARW: 1, JPG: 1 });
  assert.equal(result.skipped.symbolicLinks, 1);
  assert.equal(result.skipped.unsupportedFiles, 1);
  assert.deepEqual(result.files.map((entry) => entry.relativePath), ['album/one.ARW', 'album/two.JPG']);
  assert.equal(result.files[0].sha256, sha('raw-one'));
});

test('reuses checkpoint hashes only while the complete source identity is unchanged', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-inventory-resume-'));
  const firstPath = path.join(root, 'one.JPG');
  const secondPath = path.join(root, 'two.JPG');
  await writeFile(firstPath, 'one');
  await writeFile(secondPath, 'two');
  context.after(() => rm(root, { recursive: true, force: true }));
  const cached = new Map();
  await buildMigrationInventory(root, { label: 'first',
    onProgress: ({ checkpoint }) => cached.set(checkpoint.relativePath, checkpoint) });

  const reused = new Map();
  await buildMigrationInventory(root, { label: 'second', cachedFiles: cached,
    onProgress: ({ relativePath, reused: value }) => reused.set(relativePath, value) });
  assert.deepEqual(Object.fromEntries(reused), { 'one.JPG': true, 'two.JPG': true });

  await writeFile(secondPath, 'two changed');
  const afterChange = new Map();
  await buildMigrationInventory(root, { label: 'third', cachedFiles: cached,
    onProgress: ({ relativePath, reused: value }) => afterChange.set(relativePath, value) });
  assert.deepEqual(Object.fromEntries(afterChange), { 'one.JPG': true, 'two.JPG': false });
});

test('compares content as a multiset while reporting path-level changes and duplicates', () => {
  const expected = inventory('Lightroom', [
    file('album/a.JPG', 'same'), file('album/copy.JPG', 'same'), file('album/b.ARW', 'raw'),
  ]);
  const actual = inventory('NAS', [
    file('renamed/a.JPG', 'same'), file('album/b.ARW', 'changed'), file('extra.MP4', 'video'),
  ]);
  const report = compareMigrationInventories(expected, actual);
  assert.equal(report.summary.matchedFiles, 1);
  assert.equal(report.summary.missingFiles, 2);
  assert.equal(report.summary.extraFiles, 2);
  assert.equal(report.summary.expectedContentCovered, false);
  assert.equal(report.changedAtSamePath.length, 1);
  assert.equal(report.missing.find((entry) => entry.sha256 === sha('same')).count, 1);
});

test('accepts renamed complete content and detects duplicate actual media', () => {
  const expected = inventory('Lightroom', [file('old/a.JPG', 'same'), file('old/b.JPG', 'same')]);
  const actual = inventory('NAS', [file('new/x.JPG', 'same'), file('new/y.JPG', 'same')]);
  const report = compareMigrationInventories(expected, actual);
  assert.equal(report.summary.exactContentMatch, true);
  assert.equal(report.summary.matchedFiles, 2);
  assert.equal(report.duplicateContent[0].count, 2);
});

test('rejects unsafe or duplicate inventory paths', () => {
  assert.throws(() => validateMigrationInventory(inventory('bad', [file('../escape.JPG', 'x')])), /unsafe/u);
  const duplicate = file('same.JPG', 'x');
  assert.throws(() => validateMigrationInventory(inventory('bad', [duplicate, duplicate])), /duplicate/u);
});
