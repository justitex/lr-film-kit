import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ExifToolJpegMetadataEmbedder, jpegMetadataArguments } from '../src/jpeg-metadata.js';
import { DEFAULT_RECIPE } from '../src/recipes.js';
import { ONE_PIXEL_JPEG } from '../test-support/jpeg.js';

const execFileAsync = promisify(execFile);

test('maps independent star, color, and flag values to ExifTool XMP arguments', () => {
  assert.deepEqual(jpegMetadataArguments({ rating: 4, color: 'blue', flag: 'pick' }), [
    '-overwrite_original', '-XMP-xmp:Rating=4', '-XMP-xmp:Label=Blue',
    '-XMP-xmpDM:Pick=1', '-XMP-xmpDM:Good=True',
  ]);
  assert.match(jpegMetadataArguments({ rating: 2, color: 'none', flag: 'reject' }).join(' '), /Pick=-1/);
});

test('embeds and reads back JPEG markers without creating an ExifTool backup', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-jpeg-xmp-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, '-photo.jpg');
  await writeFile(file, ONE_PIXEL_JPEG);
  const embedder = new ExifToolJpegMetadataEmbedder();
  assert.deepEqual(await embedder.embed(file, { rating: 5, color: 'purple', flag: 'pick' }), {
    rating: 5, label: 'Purple', pick: 1, good: true,
  });
  assert.deepEqual(await embedder.embed(file, { rating: 2, color: 'red', flag: 'reject' }), {
    rating: 2, label: 'Red', pick: -1, good: false,
  });
  assert.deepEqual(await embedder.embed(file, { rating: 0, color: 'none', flag: 'none' }), {
    rating: 0, label: '', pick: 0, good: undefined,
  });
  const bytes = await readFile(file);
  assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xd8]);
  await assert.rejects(() => readFile(`${file}_original`), { code: 'ENOENT' });
});

test('embeds and verifies standard Camera Raw settings in a JPEG copy', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-jpeg-crs-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'photo.jpg');
  await writeFile(file, ONE_PIXEL_JPEG);
  const recipe = { ...DEFAULT_RECIPE, profile: 'IN', exposure: 0.75,
    toneContrast: 12, highlights: -30, shadows: 25, whiteBalance: 'custom',
    temperature: 5950, tint: 26, noiseColor: 25 };
  await new ExifToolJpegMetadataEmbedder().embed(file, { rating: 4, color: 'blue', flag: 'pick' }, recipe);
  const { stdout } = await execFileAsync('/opt/homebrew/bin/exiftool', [
    '-j', '-n', '-XMP-crs:CameraProfile', '-XMP-crs:Exposure2012',
    '-XMP-crs:WhiteBalance', '-XMP-crs:ColorTemperature', '-XMP-crs:Tint', file,
  ]);
  const [metadata] = JSON.parse(stdout);
  assert.equal(metadata.CameraProfile, 'Camera IN');
  assert.equal(metadata.Exposure2012, 0.75);
  assert.equal(metadata.WhiteBalance, 'Custom');
  assert.equal(metadata.ColorTemperature, 5950);
  assert.equal(metadata.Tint, 26);
});

test('refuses symbolic links and shared hard links before writing metadata', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-jpeg-links-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.jpg');
  await writeFile(source, ONE_PIXEL_JPEG);
  const symbolic = path.join(root, 'symbolic.jpg');
  const shared = path.join(root, 'shared.jpg');
  await symlink(source, symbolic);
  await link(source, shared);
  const embedder = new ExifToolJpegMetadataEmbedder();
  await assert.rejects(() => embedder.embed(symbolic, { rating: 5 }), /regular file/);
  await assert.rejects(() => embedder.embed(shared, { rating: 5 }), /shared hard links/);
  assert.deepEqual(await readFile(source), ONE_PIXEL_JPEG);
});
