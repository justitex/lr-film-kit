import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, appendFile, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Catalog } from '../src/catalog.js';
import { MarkerStore } from '../src/markers.js';
import { PortabilityJobStore } from '../src/portability-jobs.js';
import { ExifToolJpegMetadataEmbedder } from '../src/jpeg-metadata.js';
import { PortabilityPackageBuilder, sha256File } from '../src/portability-worker.js';
import { ONE_PIXEL_JPEG } from '../test-support/jpeg.js';
import { DEFAULT_RECIPE } from '../src/recipes.js';

const execFileAsync = promisify(execFile);

async function fixture(context, files = { 'photo.JPG': ONE_PIXEL_JPEG }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-portable-check-'));
  const library = path.join(root, 'library');
  const album = path.join(library, '活動', '20261007');
  await mkdir(album, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(album, name), bytes);
  const catalog = new Catalog(library);
  const assets = (await catalog.refresh()).map((asset) => catalog.get(asset.id));
  const markers = new MarkerStore();
  const jobs = new PortabilityJobStore();
  jobs.enqueue({ folder: '活動/20261007', includeSourceFiles: true });
  const job = jobs.claimNext();
  context.after(async () => {
    catalog.close();
    markers.close();
    jobs.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, library, album, catalog, assets, markers, jobs, job,
    outputRoot: path.join(root, 'outputs'), reserveBytes: 0 };
}

function setMarker(markers, asset, values) {
  for (const [field, value] of Object.entries(values)) {
    markers.apply({ operationId: `portable-${asset.id}-${field}-${value}`,
      mediaId: asset.id, deviceId: 'device-portable-01', field,
      baseVersion: markers.get(asset.id).versions[field], value });
  }
}

test('copies sources read-only, writes adjacent XMP, and records SHA-256 in the manifest', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-portable-worker-'));
  const library = path.join(root, 'library');
  const album = path.join(library, 'event', '20261007');
  const outputRoot = path.join(root, 'outputs');
  await mkdir(album, { recursive: true });
  const rawPath = path.join(album, 'DSC0001.ARW');
  const videoPath = path.join(album, 'C0002.MP4');
  const jpegPath = path.join(album, 'GR0003.JPG');
  await writeFile(rawPath, 'raw-original');
  await writeFile(path.join(album, 'DSC0001.xmp'), `
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmpMM:Preserved="yes">
   <xmpMM:History><rdf:Seq><rdf:li>keep me</rdf:li></rdf:Seq></xmpMM:History>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`);
  await writeFile(videoPath, 'video-original');
  await writeFile(jpegPath, 'jpeg-original');

  const catalog = new Catalog(library);
  const assets = await catalog.refresh();
  const raw = assets.find((asset) => asset.mediaType === 'raw');
  const jpeg = assets.find((asset) => asset.mediaType === 'jpeg');
  const markers = new MarkerStore();
  markers.apply({
    operationId: 'operation-portable-pick', mediaId: raw.id, deviceId: 'device-portable-01',
    field: 'flag', baseVersion: 0, value: 'pick',
  });
  setMarker(markers, jpeg, { rating: 5, color: 'blue', flag: 'pick' });
  const jobs = new PortabilityJobStore();
  const queued = jobs.enqueue({ folder: 'event/20261007', includeSourceFiles: true });
  const running = jobs.claimNext();
  let capturedManifest;
  let capturedRaw;
  let capturedXmp;
  let capturedJpegXmp;
  const builder = new PortabilityPackageBuilder({
    catalog, markers, outputRoot, reserveBytes: 0,
    recipeProvider: async (asset) => asset.id === raw.id
      ? { ...DEFAULT_RECIPE, profile: 'IN', exposure: 0.5, highlights: -20 }
      : null,
    jpegMetadataEmbedder: {
      embed: async (file, marker) => {
        assert.equal(marker.rating, 5);
        assert.equal(marker.flag, 'pick');
        setMarker(markers, jpeg, { rating: 2, color: 'red', flag: 'reject' });
        await appendFile(file, '|embedded');
      },
    },
    archiver: async (sourceDirectory, outputPath) => {
      capturedManifest = JSON.parse(await readFile(path.join(sourceDirectory, 'manifest.json'), 'utf8'));
      capturedRaw = await readFile(path.join(sourceDirectory, 'media', raw.id, 'DSC0001.ARW'), 'utf8');
      capturedXmp = await readFile(path.join(sourceDirectory, 'media', raw.id, 'DSC0001.xmp'), 'utf8');
      capturedJpegXmp = await readFile(path.join(sourceDirectory, 'media', jpeg.id, 'GR0003.xmp'), 'utf8');
      await writeFile(outputPath, 'fake-zip');
    },
  });
  const completed = await builder.process(running, jobs);

  assert.equal(completed.id, queued.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.assetCount, 3);
  assert.equal(completed.fileCount, 8);
  assert.equal(capturedRaw, 'raw-original');
  assert.match(capturedXmp, /xmpDM:pick="1"/);
  assert.match(capturedXmp, /crs:CameraProfile="Camera IN"/);
  assert.match(capturedXmp, /crs:Exposure2012="0\.50"/);
  assert.match(capturedXmp, /xmpMM:Preserved="yes"/);
  assert.match(capturedXmp, /<xmpMM:History>/u);
  assert.match(capturedJpegXmp, /xmp:Rating="5"/);
  assert.match(capturedJpegXmp, /xmp:Label="Blue"/);
  assert.match(capturedJpegXmp, /xmpDM:pick="1"/);
  const manifestRaw = capturedManifest.assets.find((asset) => asset.mediaId === raw.id);
  assert.equal(manifestRaw.portability.checksumStatus, 'complete');
  assert.equal(manifestRaw.portability.sourceSha256, 'ac6d639436553544d7ed927f7f83342badfbb7e845b74284bcbb0aa58d488069');
  assert.equal(manifestRaw.portability.recipeMetadata, 'camera-raw-settings-and-exact-lrfilm-json');
  assert.equal(manifestRaw.portability.existingXmpMerged, true);
  const manifestJpeg = capturedManifest.assets.find((asset) => asset.mediaId === jpeg.id);
  assert.equal(manifestJpeg.marker.rating, 5);
  assert.equal(markers.get(jpeg.id).rating, 2);
  assert.equal(manifestJpeg.portability.jpegMetadata, 'embedded-and-verified-in-package-copy');
  assert.notEqual(manifestJpeg.portability.packageSha256, manifestJpeg.portability.sourceSha256);
  assert.equal(await readFile(rawPath, 'utf8'), 'raw-original');
  assert.equal(await readFile(jpegPath, 'utf8'), 'jpeg-original');
  assert.equal((await stat(builder.outputPath(completed))).size, 8);

  catalog.close();
  markers.close();
  jobs.close();
});

test('real ZIP round trip preserves sources and contains verified independent JPEG markers', async (context) => {
  const data = await fixture(context, {
    '同拍.ARW': 'synthetic-raw-original', '同拍.JPG': ONE_PIXEL_JPEG,
    '淘汰.JPG': ONE_PIXEL_JPEG, '無標記.JPG': ONE_PIXEL_JPEG,
    '同拍.MP4': 'synthetic-video-original',
  });
  const expected = new Map([
    ['同拍.JPG', { rating: 5, color: 'blue', flag: 'pick' }],
    ['淘汰.JPG', { rating: 2, color: 'red', flag: 'reject' }],
    ['無標記.JPG', { rating: 0, color: 'none', flag: 'none' }],
    ['同拍.ARW', { rating: 1, color: 'yellow', flag: 'none' }],
    ['同拍.MP4', { rating: 4, color: 'green', flag: 'reject' }],
  ]);
  const originals = new Map();
  for (const asset of data.assets) {
    setMarker(data.markers, asset, expected.get(asset.name));
    const source = data.catalog.sourcePath(asset);
    if (asset.mediaType === 'jpeg') {
      await execFileAsync('/opt/homebrew/bin/exiftool', [
        '-overwrite_original', '-EXIF:DateTimeOriginal=2026:10:07 12:34:56',
        '-EXIF:Orientation#=6', '-EXIF:Make=RICOH', '-XMP-dc:Description=Keep description', source,
      ]);
      // Give unflagged/rejected output stale metadata to overwrite or clear.
      await new ExifToolJpegMetadataEmbedder().embed(source, { rating: 3, color: 'purple', flag: 'pick' });
    }
    originals.set(asset.id, await readFile(source));
  }
  const builder = new PortabilityPackageBuilder(data);
  const completed = await builder.process(data.job, data.jobs);
  const archive = builder.outputPath(completed);
  assert.equal(completed.sha256, await sha256File(archive));
  assert.equal(completed.assetCount, 5);
  assert.equal(completed.fileCount, 12);
  const extracted = path.join(data.root, 'extracted');
  await execFileAsync('/usr/bin/ditto', ['-x', '-k', archive, extracted]);
  const manifest = JSON.parse(await readFile(path.join(extracted, 'manifest.json'), 'utf8'));
  const fileList = await readFile(path.join(extracted, 'files.tsv'), 'utf8');
  const checksums = await readFile(path.join(extracted, 'SHA256SUMS'), 'utf8');
  assert.match(fileList, /^kind\tmediaId\tbytes\tsha256\tpath\tsourceSha256/mu);
  assert.match(checksums, /  files\.tsv$/mu);
  assert.equal(manifest.assets.length, 5);
  assert.equal(new Set(manifest.assets.map((entry) => entry.portability.packageRelativePath)).size, 5);
  for (const file of manifest.files) {
    const packaged = path.join(extracted, file.path);
    assert.equal((await stat(packaged)).size, file.bytes);
    assert.equal(await sha256File(packaged), file.sha256);
  }
  for (const entry of manifest.assets) {
    const asset = data.assets.find((candidate) => candidate.id === entry.mediaId);
    const original = originals.get(asset.id);
    const packaged = path.join(extracted, entry.portability.packageRelativePath);
    const bytes = await readFile(packaged);
    assert.deepEqual(await readFile(data.catalog.sourcePath(asset)), original);
    assert.equal(entry.portability.sourceSha256, createHash('sha256').update(original).digest('hex'));
    assert.equal(entry.portability.packageSha256, await sha256File(packaged));
    if (asset.mediaType === 'jpeg') {
      const { stdout } = await execFileAsync('/opt/homebrew/bin/exiftool', [
        '-j', '-n', '-XMP-xmp:Rating', '-XMP-xmp:Label', '-XMP-xmpDM:Pick',
        '-XMP-xmpDM:Good', '-EXIF:DateTimeOriginal', '-EXIF:Orientation',
        '-EXIF:Make', '-XMP-dc:Description', packaged,
      ]);
      const [metadata] = JSON.parse(stdout);
      const marker = expected.get(asset.name);
      assert.equal(metadata.Rating, marker.rating);
      assert.equal(metadata.Pick, { pick: 1, reject: -1, none: 0 }[marker.flag]);
      assert.equal(metadata.Label ?? '', { blue: 'Blue', red: 'Red', none: '' }[marker.color]);
      assert.equal(metadata.Good, { pick: true, reject: false, none: undefined }[marker.flag]);
      assert.equal(metadata.DateTimeOriginal, '2026:10:07 12:34:56');
      assert.equal(metadata.Orientation, 6);
      assert.equal(metadata.Make, 'RICOH');
      assert.equal(metadata.Description, 'Keep description');
      const startOfScan = Buffer.from([0xff, 0xda]);
      assert.deepEqual(bytes.subarray(bytes.indexOf(startOfScan)), original.subarray(original.indexOf(startOfScan)));
      const xmp = await readFile(path.join(extracted, entry.portability.xmpPackageRelativePath), 'utf8');
      assert.match(xmp, new RegExp(`xmp:Rating="${marker.rating}"`));
      assert.match(xmp, new RegExp(`xmpDM:pick="${metadata.Pick}"`));
      await assert.rejects(() => access(`${packaged}_original`), { code: 'ENOENT' });
    } else {
      assert.deepEqual(bytes, original);
    }
  }
  assert.deepEqual(await readdir(builder.packageRoot), [completed.outputName]);
});

test('metadata failure removes partial files and never publishes a package', async (context) => {
  const data = await fixture(context);
  let archived = false;
  const builder = new PortabilityPackageBuilder({ ...data,
    jpegMetadataEmbedder: { embed: async () => { throw new Error('JPEG readback mismatch'); } },
    archiver: async () => { archived = true; },
  });
  await assert.rejects(() => builder.process(data.job, data.jobs), /readback mismatch/);
  assert.equal(archived, false);
  assert.deepEqual(await readdir(builder.packageRoot), []);
  assert.deepEqual(await readFile(path.join(data.album, 'photo.JPG')), ONE_PIXEL_JPEG);
});

test('atomic publication never replaces a conflicting output created during archiving', async (context) => {
  const data = await fixture(context, { 'photo.ARW': 'raw-original' });
  const builder = new PortabilityPackageBuilder({ ...data,
    archiver: async (source, temporary) => {
      await writeFile(temporary, 'new-zip');
      await writeFile(builder.outputPath(data.job), 'existing-zip', { flag: 'wx' });
    },
  });
  await assert.rejects(() => builder.process(data.job, data.jobs), { code: 'EEXIST' });
  assert.equal(await readFile(builder.outputPath(data.job), 'utf8'), 'existing-zip');
  assert.deepEqual(await readdir(builder.packageRoot), [data.job.outputName]);
});

test('recovers an already published archive with its complete file count after a completion interruption', async (context) => {
  const data = await fixture(context, { 'photo.ARW': 'raw-original' });
  let archiveCalls = 0;
  const builder = new PortabilityPackageBuilder({ ...data,
    archiver: async (source, temporary) => {
      archiveCalls += 1;
      await writeFile(temporary, 'complete-archive');
    },
  });
  const interrupted = Object.create(data.jobs);
  interrupted.complete = () => { throw new Error('Simulated interruption after publication'); };
  await assert.rejects(() => builder.process(data.job, interrupted), /after publication/);
  assert.equal(data.jobs.get(data.job.id).fileCount, 5);
  await rename(data.library, path.join(data.root, 'offline-library'));
  const completed = await builder.process(data.jobs.get(data.job.id), data.jobs);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.fileCount, 5);
  assert.equal(completed.assetCount, 1);
  assert.equal(completed.sha256, await sha256File(builder.outputPath(completed)));
  assert.equal(archiveCalls, 1);
});

test('rejects empty archiver output before atomic publication', async (context) => {
  const data = await fixture(context, { 'photo.ARW': 'raw-original' });
  const builder = new PortabilityPackageBuilder({ ...data,
    archiver: async (source, temporary) => writeFile(temporary, ''),
  });
  await assert.rejects(() => builder.process(data.job, data.jobs), /non-empty regular file/);
  assert.deepEqual(await readdir(builder.packageRoot), []);
});

test('rejects direct and symlinked package roots inside the source library before writing', async (context) => {
  const data = await fixture(context);
  const alias = path.join(data.root, 'library-alias');
  await symlink(data.library, alias);
  for (const outputRoot of [data.library, alias]) {
    const builder = new PortabilityPackageBuilder({ ...data, outputRoot });
    await assert.rejects(() => builder.process(data.job, data.jobs), /outside the read-only source library/);
  }
  assert.deepEqual(await readdir(data.library), ['活動']);
});

test('creates a real ZIP with the macOS package archiver', async (context) => {
  try {
    await access('/usr/bin/ditto');
  } catch {
    context.skip('macOS ditto is unavailable');
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-portable-zip-'));
  const library = path.join(root, 'library');
  const album = path.join(library, '活動', '20261008');
  await mkdir(album, { recursive: true });
  await writeFile(path.join(album, 'GR0001.ARW'), 'raw-original');
  const catalog = new Catalog(library);
  await catalog.refresh();
  const markers = new MarkerStore();
  const jobs = new PortabilityJobStore();
  jobs.enqueue({ folder: '活動/20261008', includeSourceFiles: true });
  const builder = new PortabilityPackageBuilder({
    catalog, markers, outputRoot: path.join(root, 'outputs'), reserveBytes: 0,
  });
  const completed = await builder.process(jobs.claimNext(), jobs);
  const signature = await readFile(builder.outputPath(completed));
  assert.equal(signature.subarray(0, 2).toString('ascii'), 'PK');
  assert.equal(completed.status, 'completed');
  assert.equal(completed.assetCount, 1);
  catalog.close();
  markers.close();
  jobs.close();
});

test('fails the preflight before copying when reserved disk space is unavailable', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-portable-space-'));
  const library = path.join(root, 'library');
  const album = path.join(library, 'event', '20261009');
  await mkdir(album, { recursive: true });
  const source = path.join(album, 'DSC0002.ARW');
  await writeFile(source, 'source-stays-here');
  const catalog = new Catalog(library);
  await catalog.refresh();
  const markers = new MarkerStore();
  const jobs = new PortabilityJobStore();
  jobs.enqueue({ folder: 'event/20261009', includeSourceFiles: true });
  const builder = new PortabilityPackageBuilder({
    catalog, markers, outputRoot: path.join(root, 'outputs'), reserveBytes: Number.MAX_SAFE_INTEGER,
  });
  await assert.rejects(() => builder.process(jobs.claimNext(), jobs), /空間不足/);
  assert.equal(await readFile(source, 'utf8'), 'source-stays-here');
  catalog.close();
  markers.close();
  jobs.close();
});
