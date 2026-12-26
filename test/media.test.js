import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  embeddedJpegTagsForSize, ensurePreview, prunePreviewCache, sipsOrientationArgs,
} from '../src/media.js';

test('maps EXIF orientation to pixel transforms for browser-safe previews', () => {
  assert.deepEqual(sipsOrientationArgs(1), []);
  assert.deepEqual(sipsOrientationArgs(3), ['-r', '180']);
  assert.deepEqual(sipsOrientationArgs(6), ['-r', '90']);
  assert.deepEqual(sipsOrientationArgs(8), ['-r', '270']);
});

test('uses the compact RAW preview for tiles and the full embedded JPEG for the viewer', () => {
  assert.deepEqual(embeddedJpegTagsForSize(320), ['-PreviewImage', '-JpgFromRaw']);
  assert.deepEqual(embeddedJpegTagsForSize(640), ['-PreviewImage', '-JpgFromRaw']);
  assert.deepEqual(embeddedJpegTagsForSize(1600), ['-JpgFromRaw', '-PreviewImage']);
});

test('serves an existing preview while its source volume is offline', async () => {
  const cacheRoot = await mkdtemp(path.join(os.tmpdir(), 'lr-film-preview-'));
  const previewRoot = path.join(cacheRoot, 'previews');
  const preview = path.join(previewRoot, 'offline-photo-320-v2.jpg');
  await mkdir(previewRoot);
  await writeFile(preview, 'cached JPEG');

  const catalog = {
    sourcePath() {
      return path.join(cacheRoot, 'offline-library', 'photo.ARW');
    },
  };
  const result = await ensurePreview(catalog, { id: 'offline-photo' }, cacheRoot, 320);

  assert.equal(result, preview);
  assert.equal(await readFile(result, 'utf8'), 'cached JPEG');
});

test('prunes the oldest preview files to the configured byte limit', async () => {
  const cacheRoot = await mkdtemp(path.join(os.tmpdir(), 'lr-film-prune-'));
  const previewRoot = path.join(cacheRoot, 'previews');
  await mkdir(previewRoot);
  await writeFile(path.join(previewRoot, 'old-320.jpg'), '12345');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const keep = path.join(previewRoot, 'keep-320.jpg');
  await writeFile(keep, '67890');

  const result = await prunePreviewCache(cacheRoot, 5, keep);
  assert.deepEqual(result, { totalBytes: 5, removed: 1 });
  assert.equal(await readFile(keep, 'utf8'), '67890');
});
