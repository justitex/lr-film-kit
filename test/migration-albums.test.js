import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { buildAlbumManifest, resolveAlbumManifest,
  validateAlbumManifest } from '../src/migration-albums.js';

function sha(body) { return createHash('sha256').update(body).digest('hex'); }

function file(relativePath, body) {
  return { relativePath, extension: relativePath.split('.').pop().toUpperCase(),
    bytes: Buffer.byteLength(body), sha256: sha(body) };
}

function inventory(label, files) {
  return { schemaVersion: 1, generatedAt: '2026-10-07T00:00:00.000Z', label,
    counts: { files: files.length, totalBytes: files.reduce((sum, item) => sum + item.bytes, 0) }, files };
}

test('builds a hierarchical album manifest with content identities and no absolute paths', () => {
  const source = inventory('Lightroom', [file('old/a.ARW', 'a'), file('old/b.JPG', 'b')]);
  const manifest = buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'trips', name: '旅行', members: [] },
    { id: 'taipei', name: '台北', parentId: 'trips', members: ['old/a.ARW', 'old/b.JPG'] },
    { id: 'favorites', name: '最愛', members: ['old/a.ARW'] },
  ] });

  assert.deepEqual(manifest.counts, { albums: 3, memberships: 3, uniqueSourceFiles: 2 });
  assert.equal(manifest.albums[1].parentId, 'trips');
  assert.equal(manifest.albums[1].members[0].sha256, sha('a'));
  assert.equal(JSON.stringify(manifest).includes('/Users/'), false);
  assert.match(manifest.sourceInventory.identity, /^[a-f0-9]{64}$/u);
});

test('resolves renamed album members by content while preferring an exact matching path', () => {
  const source = inventory('Lightroom', [file('old/a.ARW', 'a'), file('old/b.JPG', 'b')]);
  const manifest = buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'album', name: '相簿', members: ['old/a.ARW', 'old/b.JPG'] },
  ] });
  const target = inventory('NAS', [file('renamed/a.ARW', 'a'), file('old/b.JPG', 'b')]);
  const report = resolveAlbumManifest(manifest, target);

  assert.equal(report.summary.complete, true);
  assert.equal(report.summary.contentMatches, 1);
  assert.equal(report.summary.exactPathMatches, 1);
  assert.deepEqual(report.albums[0].members.map((member) => member.targetRelativePath),
    ['renamed/a.ARW', 'old/b.JPG']);
});

test('fails closed for missing content and ambiguous duplicate targets', () => {
  const source = inventory('Lightroom', [file('old/a.JPG', 'same'), file('old/b.JPG', 'missing')]);
  const manifest = buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'album', name: '相簿', members: ['old/a.JPG', 'old/b.JPG'] },
  ] });
  const target = inventory('NAS', [file('copy/one.JPG', 'same'), file('copy/two.JPG', 'same')]);
  const report = resolveAlbumManifest(manifest, target);

  assert.equal(report.summary.complete, false);
  assert.equal(report.summary.ambiguousMemberships, 1);
  assert.equal(report.summary.missingMemberships, 1);
  assert.deepEqual(report.ambiguous[0].candidatePaths, ['copy/one.JPG', 'copy/two.JPG']);
});

test('never resolves two distinct duplicate source assets to the same target file', () => {
  const source = inventory('Lightroom', [file('old/a.JPG', 'same'), file('old/b.JPG', 'same')]);
  const manifest = buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'album', name: '相簿', members: ['old/a.JPG', 'old/b.JPG'] },
  ] });
  const target = inventory('NAS', [file('copy/only.JPG', 'same')]);
  const report = resolveAlbumManifest(manifest, target);

  assert.equal(report.summary.resolvedMemberships, 0);
  assert.equal(report.summary.ambiguousMemberships, 2);
  assert.equal(report.summary.complete, false);
});

test('rejects unknown members, duplicate membership, broken parents, and cycles', () => {
  const source = inventory('Lightroom', [file('a.JPG', 'a')]);
  assert.throws(() => buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'album', name: '相簿', members: ['missing.JPG'] },
  ] }), /absent/u);
  assert.throws(() => buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'album', name: '相簿', members: ['a.JPG', 'a.JPG'] },
  ] }), /duplicate members/u);
  assert.throws(() => buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'album', name: '相簿', parentId: 'missing', members: [] },
  ] }), /unknown parent/u);
  assert.throws(() => buildAlbumManifest(source, { schemaVersion: 1, albums: [
    { id: 'a', name: 'A', parentId: 'b', members: [] },
    { id: 'b', name: 'B', parentId: 'a', members: [] },
  ] }), /cycle/u);
  assert.throws(() => validateAlbumManifest({ schemaVersion: 1, albums: [
    { id: 'a', name: 'A', parentId: null,
      members: [{ sourceRelativePath: '../escape.JPG', bytes: 1, sha256: sha('x') }] },
  ] }), /unsafe/u);
  assert.throws(() => validateAlbumManifest({ schemaVersion: 1, albums: [
    { id: 'a', name: 'A', parentId: null,
      members: [{ sourceRelativePath: 'same.JPG', bytes: 1, sha256: sha('x') }] },
    { id: 'b', name: 'B', parentId: null,
      members: [{ sourceRelativePath: 'same.JPG', bytes: 1, sha256: sha('y') }] },
  ] }), /conflicting content/u);
});
