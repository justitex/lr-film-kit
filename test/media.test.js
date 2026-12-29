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

// Real sips: every EXIF orientation must give the upright picture. A 3×2 image with a
// different colour per pixel is turned by sips and compared with the EXIF definition.
test('sips orientation arguments turn every EXIF orientation upright', { skip: process.platform !== 'darwin' && 'sips is macOS only' }, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lr-film-orient-'));
  const width = 3; const height = 2;
  const colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255]];
  // Uncompressed 24-bit BMP (bottom-up rows, 4-byte row padding) that sips reads and writes.
  const bmp = (w, h, pixel) => {
    const row = Math.ceil((w * 3) / 4) * 4;
    const buffer = Buffer.alloc(54 + row * h);
    buffer.write('BM'); buffer.writeUInt32LE(buffer.length, 2); buffer.writeUInt32LE(54, 10);
    buffer.writeUInt32LE(40, 14); buffer.writeInt32LE(w, 18); buffer.writeInt32LE(h, 22);
    buffer.writeUInt16LE(1, 26); buffer.writeUInt16LE(24, 28); buffer.writeUInt32LE(row * h, 34);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const [r, g, b] = pixel(x, y);
        buffer.set([b, g, r], 54 + (h - 1 - y) * row + x * 3);
      }
    }
    return buffer;
  };
  const readBmp = (buffer) => {
    const offset = buffer.readUInt32LE(10); const w = buffer.readInt32LE(18); const h = Math.abs(buffer.readInt32LE(22));
    const bits = buffer.readUInt16LE(28); const step = bits / 8; const row = Math.ceil((w * step) / 4) * 4;
    const bottomUp = buffer.readInt32LE(22) > 0;
    return { w, h, at: (x, y) => { const i = offset + (bottomUp ? h - 1 - y : y) * row + x * step; return [buffer[i + 2], buffer[i + 1], buffer[i]]; } };
  };
  const source = path.join(directory, 'source.bmp');
  await writeFile(source, bmp(width, height, (x, y) => colours[y * width + x]));
  // Where stored pixel (x, y) appears in the upright picture, per the EXIF definition.
  const upright = {
    2: (x, y) => [width - 1 - x, y], 3: (x, y) => [width - 1 - x, height - 1 - y], 4: (x, y) => [x, height - 1 - y],
    5: (x, y) => [y, x], 6: (x, y) => [height - 1 - y, x], 7: (x, y) => [height - 1 - y, width - 1 - x], 8: (x, y) => [y, width - 1 - x],
  };
  for (const [orientation, place] of Object.entries(upright)) {
    const output = path.join(directory, `o${orientation}.bmp`);
    await run('/usr/bin/sips', [...sipsOrientationArgs(orientation), '-s', 'format', 'bmp', source, '--out', output]);
    const image = readBmp(await readFile(output));
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const [ux, uy] = place(x, y);
        assert.deepEqual(image.at(ux, uy), colours[y * width + x], `orientation ${orientation}, pixel ${x},${y}`);
      }
    }
  }
});
