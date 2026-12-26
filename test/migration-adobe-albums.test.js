import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { ADOBE_SNAPSHOT_SCHEMA,
  buildAlbumDefinitionsFromAdobeSnapshot } from '../src/migration-adobe-albums.js';

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

function inventory(files) {
  return { schemaVersion: 1, label: 'Lightroom', counts: {
    files: files.length, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
  }, files };
}

function file(relativePath, body) {
  return { relativePath, extension: relativePath.split('.').pop().toUpperCase(),
    bytes: body.length, sha256: sha(body) };
}

function asset(id, fileName, body) {
  return { id, type: 'asset', subtype: 'image', payload: { importSource: {
    fileName, fileSize: body.length, sha256: sha(body),
  } } };
}

function page(resources, next = false) {
  return { resources, links: next ? { next: { href: 'next-page' } } : {} };
}

function snapshot(albums, albumAssets, assets) {
  return { schema: ADOBE_SNAPSHOT_SCHEMA, schemaVersion: 1,
    albums: { complete: true, pages: [page(albums)] }, albumAssets, assets };
}

test('adapts complete Adobe API pages into hierarchical album definitions by original hash', () => {
  const original = inventory([
    file('2026/10/DSC0001.ARW', 'raw-one'),
    file('renamed/DSC0002.JPG', 'jpeg-two'),
  ]);
  const raw = asset('asset-raw', 'DSC0001.ARW', 'raw-one');
  const jpeg = asset('asset-jpeg', 'DSC0002.JPG', 'jpeg-two');
  const adobe = snapshot([
    { id: 'trips', type: 'album', subtype: 'project_set', payload: { name: '旅行' } },
    { id: 'taipei', type: 'album', subtype: 'project',
      payload: { name: '台北', parent: { id: 'trips' } } },
    { id: 'favorites', type: 'album', subtype: 'project', payload: { name: '精選' } },
  ], {
    taipei: { complete: true, pages: [page([
      { id: 'membership-1', type: 'album_asset', asset: raw },
      { id: 'membership-2', type: 'album_asset', asset: jpeg },
    ])] },
    favorites: { complete: true, pages: [page([
      { id: 'membership-3', type: 'album_asset', asset: { id: 'asset-raw' } },
    ])] },
  }, { complete: true, pages: [page([raw, jpeg])] });

  assert.deepEqual(buildAlbumDefinitionsFromAdobeSnapshot(original, adobe), {
    schemaVersion: 1,
    albums: [
      { id: 'trips', name: '旅行', parentId: null, members: [] },
      { id: 'taipei', name: '台北', parentId: 'trips',
        members: ['2026/10/DSC0001.ARW', 'renamed/DSC0002.JPG'] },
      { id: 'favorites', name: '精選', parentId: null, members: ['2026/10/DSC0001.ARW'] },
    ],
  });
});

test('requires every captured Adobe page set to be explicitly complete', () => {
  const original = inventory([file('photo.JPG', 'photo')]);
  const adobe = snapshot([
    { id: 'album', type: 'album', subtype: 'project', payload: { name: '相簿' } },
  ], { album: { complete: true, pages: [page([], true)] } });
  assert.throws(() => buildAlbumDefinitionsFromAdobeSnapshot(original, adobe), /incomplete/u);
});

test('fails closed when duplicate downloaded originals cannot identify an Adobe asset', () => {
  const original = inventory([
    file('one/duplicate.JPG', 'same'), file('two/duplicate.JPG', 'same'),
  ]);
  const duplicate = asset('asset', 'duplicate.JPG', 'same');
  const adobe = snapshot([
    { id: 'album', type: 'album', subtype: 'project', payload: { name: '相簿' } },
  ], { album: { complete: true, pages: [page([
    { id: 'membership', type: 'album_asset', asset: duplicate },
  ])] } });
  assert.throws(() => buildAlbumDefinitionsFromAdobeSnapshot(original, adobe), /ambiguous/u);
});

test('rejects uncaptured parents and missing leaf album membership listings', () => {
  const original = inventory([]);
  assert.throws(() => buildAlbumDefinitionsFromAdobeSnapshot(original, snapshot([
    { id: 'album', type: 'album', subtype: 'project',
      payload: { name: '相簿', parent: { id: 'missing' } } },
  ], {})), /uncaptured parent/u);
  assert.throws(() => buildAlbumDefinitionsFromAdobeSnapshot(original, snapshot([
    { id: 'album', type: 'album', subtype: 'project', payload: { name: '相簿' } },
  ], {})), /no complete asset page set/u);
});
