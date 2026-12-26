import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Catalog } from '../src/catalog.js';
import { IphoneExportJobStore, sourceIdentityFor } from '../src/iphone-export-jobs.js';
import { IphonePhotoExporter, iphoneMetadataArguments } from '../src/iphone-export-worker.js';
import { sha256File } from '../src/portability-worker.js';

const execFileAsync = promisify(execFile);
const ffmpeg = '/opt/homebrew/bin/ffmpeg';
const exiftool = '/opt/homebrew/bin/exiftool';

test('metadata arguments replace output GPS and normalize orientation', () => {
  const args = iphoneMetadataArguments('/source/photo.jpg', { latitude: -25.1, longitude: -121.2 });
  assert.ok(args.includes('-EXIF:Orientation#=1'));
  assert.ok(args.includes('-GPS:GPSLatitude#=25.1'));
  assert.ok(args.includes('-GPS:GPSLatitudeRef=S'));
  assert.ok(args.includes('-GPS:GPSLongitudeRef=W'));
});

test('refuses a queued iPhone job when its source identity has changed', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-iphone-stale-'));
  const library = path.join(root, 'library');
  const source = path.join(library, 'photo.JPG');
  await mkdir(library);
  await writeFile(source, 'before');
  const before = await stat(source, { bigint: true });
  const jobs = new IphoneExportJobStore();
  jobs.enqueue({ mediaId: 'photo_123456', mediaName: 'photo.JPG', sourceFormat: 'JPG',
    sourceIdentity: sourceIdentityFor(before) });
  const running = jobs.claimNext();
  await writeFile(source, 'changed-source');
  const catalog = {
    root: library,
    get: () => ({ id: running.mediaId, name: 'photo.JPG', relativePath: 'photo.JPG',
      folder: '', mediaType: 'jpeg', capturedAt: '2026-10-07T00:00:00.000Z' }),
    sourcePath: () => source,
  };
  const exporter = new IphonePhotoExporter({ catalog, projectRoot: process.cwd(),
    dataRoot: path.join(root, 'data'), outputRoot: path.join(root, 'output') });
  context.after(async () => { jobs.close(); await rm(root, { recursive: true, force: true }); });
  await assert.rejects(() => exporter.process(running, jobs), /source changed after/u);
});

test('real JPEG iPhone export is 2560px sRGB with verified date and approved GPS', async (context) => {
  try { await stat(ffmpeg); await stat(exiftool); } catch { context.skip('ffmpeg or exiftool unavailable'); }
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-iphone-export-'));
  const library = path.join(root, 'library');
  const album = path.join(library, '隨手拍', '2026 09-10');
  const outputRoot = path.join(root, 'outputs');
  await mkdir(album, { recursive: true });
  const source = path.join(album, '街景.JPG');
  await execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'color=c=red:s=3200x1800', '-frames:v', '1', '-y', source]);
  await execFileAsync(exiftool, ['-overwrite_original', '-DateTimeOriginal=2026:10:07 12:34:56',
    '-CreateDate=2026:10:07 12:34:56', '-OffsetTimeOriginal=+08:00',
    '-Make=SONY', '-Model=ILCE-7CR', '-LensMake=Tamron', '-LensInfo=35-100mm f/2.8',
    '-LensModel=TAMRON 35-100mm F2.8 A078 E',
    '-FocalLength=35', '-FocalLengthIn35mmFormat=35', '-ExposureTime=1/800', '-FNumber=4', '-ISO=6400',
    '-Orientation#=1', '-GPSLatitude#=24.1', '-GPSLongitude#=120.2', source]);
  const sourceBefore = await readFile(source);
  const catalog = new Catalog(library);
  const [publicAsset] = await catalog.refresh();
  const asset = catalog.get(publicAsset.id);
  const sourceStat = await stat(source, { bigint: true });
  const jobs = new IphoneExportJobStore();
  jobs.enqueue({ mediaId: asset.id, mediaName: asset.name, folder: asset.folder,
    sourceFormat: asset.format, sourceIdentity: sourceIdentityFor(sourceStat),
    location: { name: '大安區', latitude: 25.0332, longitude: 121.5356, source: 'lr-film-approved' } });
  const running = jobs.claimNext();
  const exporter = new IphonePhotoExporter({ catalog, projectRoot: process.cwd(),
    dataRoot: path.join(root, 'data'), outputRoot });
  context.after(async () => { catalog.close(); jobs.close(); await rm(root, { recursive: true, force: true }); });

  const completed = await exporter.process(running, jobs);
  const output = exporter.outputPath(completed);
  const { stdout } = await execFileAsync(exiftool, ['-j', '-n', '-ImageWidth', '-ImageHeight',
    '-DateTimeOriginal', '-OffsetTimeOriginal', '-Orientation', '-GPSLatitude', '-GPSLongitude',
    '-Make', '-Model', '-LensMake', '-LensInfo', '-LensModel', '-FocalLength', '-ExposureTime', '-FNumber', '-ISO',
    '-ExifVersion', '-ComponentsConfiguration', '-ExifImageWidth', '-ExifImageHeight',
    '-YCbCrPositioning', '-FlashpixVersion', '-InteropIndex', '-InteropVersion', '-validate',
    '-ICC_Profile:ProfileDescription', output]);
  const [metadata] = JSON.parse(stdout);
  assert.equal(Math.max(metadata.ImageWidth, metadata.ImageHeight), 2560);
  assert.match(metadata.ProfileDescription, /sRGB/i);
  assert.equal(metadata.DateTimeOriginal, '2026:10:07 12:34:56');
  assert.equal(metadata.OffsetTimeOriginal, '+08:00');
  assert.equal(metadata.Orientation, 1);
  assert.ok(Math.abs(metadata.GPSLatitude - 25.0332) < 0.000001);
  assert.ok(Math.abs(metadata.GPSLongitude - 121.5356) < 0.000001);
  assert.equal(metadata.Make, 'SONY');
  assert.equal(metadata.Model, 'ILCE-7CR');
  assert.equal(metadata.LensMake, 'Tamron');
  assert.equal(metadata.LensInfo, '35 100 2.8 2.8');
  assert.equal(metadata.LensModel, 'TAMRON 35-100mm F2.8 A078 E');
  assert.equal(metadata.FocalLength, 35);
  assert.equal(metadata.ExposureTime, 1 / 800);
  assert.equal(metadata.FNumber, 4);
  assert.equal(metadata.ISO, 6400);
  assert.equal(metadata.ExifVersion, '0232');
  assert.equal(metadata.ExifImageWidth, metadata.ImageWidth);
  assert.equal(metadata.ExifImageHeight, metadata.ImageHeight);
  assert.equal(metadata.YCbCrPositioning, 2);
  assert.equal(metadata.Validate, '0 0 0');
  assert.deepEqual(await readFile(source), sourceBefore);
  assert.equal(completed.sourceSha256, await sha256File(source));
  assert.equal(completed.outputSha256, await sha256File(output));
  const manifest = JSON.parse(await readFile(exporter.manifestPath(completed), 'utf8'));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.output.colorSpace, 'sRGB');
  assert.equal(manifest.approvedLocation.name, '大安區');
  assert.equal(manifest.output.exif.Model, 'ILCE-7CR');
  assert.equal(manifest.output.exif.LensModel, 'TAMRON 35-100mm F2.8 A078 E');
  assert.deepEqual(manifest.output.exifStructure, {
    version: '0232', width: metadata.ImageWidth, height: metadata.ImageHeight, validate: '0 0 0',
  });

  const unknown = path.join(path.dirname(output), 'keep.txt');
  await writeFile(unknown, 'keep');
  assert.equal(await exporter.cleanup(completed, jobs, new Date(completed.expiresAt)), true);
  assert.equal(await readFile(unknown, 'utf8'), 'keep');
});

test('source identity: only a change-time difference is let through', async () => {
  const { compareSourceIdentity } = await import('../src/iphone-export-jobs.js');
  const base = { dev: 9n, ino: 42n, size: 100n, mtimeNs: 1000n, ctimeNs: 1000n };
  const identity = sourceIdentityFor(base);
  assert.equal(compareSourceIdentity(identity, base), 'same');
  // The NAS reported a passing ctime for an untouched file (D-083).
  assert.equal(compareSourceIdentity(identity, { ...base, ctimeNs: 2000n }), 'ctime-only');
  assert.equal(compareSourceIdentity(identity, { ...base, ino: 43n }), 'changed', 'a replaced file');
  assert.equal(compareSourceIdentity(identity, { ...base, size: 101n }), 'changed');
  assert.equal(compareSourceIdentity(identity, { ...base, mtimeNs: 1001n }), 'changed');
  assert.equal(compareSourceIdentity('garbage', base), 'changed');
});

test('a queued job whose source only changed status time still exports, with a warning', async (context) => {
  try { await stat(ffmpeg); await stat(exiftool); } catch { context.skip('ffmpeg or exiftool unavailable'); return; }
  const { chmod } = await import('node:fs/promises');
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-iphone-ctime-'));
  const library = path.join(root, 'library');
  await mkdir(library);
  const source = path.join(library, 'photo.JPG');
  await execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=640x400', '-frames:v', '1', '-y', source]);
  await execFileAsync(exiftool, ['-overwrite_original', '-DateTimeOriginal=2026:10:07 12:34:56', source]);
  const catalog = new Catalog(library);
  const [publicAsset] = await catalog.refresh();
  const asset = catalog.get(publicAsset.id);
  const jobs = new IphoneExportJobStore();
  jobs.enqueue({ mediaId: asset.id, mediaName: asset.name, folder: asset.folder, sourceFormat: asset.format,
    sourceIdentity: sourceIdentityFor(await stat(source, { bigint: true })) });
  const running = jobs.claimNext();
  // chmod changes the status-change time and nothing else.
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  await chmod(source, 0o644);
  await chmod(source, 0o600);
  const warnings = [];
  const exporter = new IphonePhotoExporter({ catalog, projectRoot: process.cwd(), dataRoot: path.join(root, 'data'),
    outputRoot: path.join(root, 'out'), warn: (message) => warnings.push(message) });
  context.after(async () => { catalog.close(); jobs.close(); await rm(root, { recursive: true, force: true }); });
  const completed = await exporter.process(running, jobs);
  assert.equal(completed.status, 'completed');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /change time differs/u);
});
