import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Catalog, catalogRootKey, legacyGroupedId, mediaId } from '../src/catalog.js';

test('indexes RAW, JPEG, and MP4 as independent related assets and skips unsafe folders', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-catalog-'));
  const album = path.join(root, '活動相簿');
  await mkdir(album);
  await writeFile(path.join(album, 'DSC0001.ARW'), 'raw');
  await writeFile(path.join(album, 'DSC0001.jpg'), 'jpeg');
  await writeFile(path.join(album, 'DSC0002.JPG'), 'jpeg');
  await writeFile(path.join(album, 'C0003.MP4'), 'video');
  await mkdir(path.join(root, '_輸出'));
  await writeFile(path.join(root, '_輸出', 'render.jpg'), 'derived');
  await mkdir(path.join(album, 'RAW轉風格'));
  await writeFile(path.join(album, 'RAW轉風格', 'DSC0001.jpg'), 'reference render');
  await mkdir(path.join(album, 'FL2 FL3'));
  await writeFile(path.join(album, 'FL2 FL3', 'DSC0002.jpg'), 'additional reference render');
  await symlink('/tmp', path.join(root, 'escape'));
  await mkdir(path.join(album, '_cull_report', 'thumbs'), { recursive: true });
  await writeFile(path.join(album, '_cull_report', 'thumbs', 'DSC0001.jpg'), 'cull thumbnail');
  for (const folder of ['CLIP', 'THMBNL', 'SUB']) await mkdir(path.join(root, 'M4ROOT', folder), { recursive: true });
  await writeFile(path.join(root, 'M4ROOT', 'CLIP', 'C0001.MP4'), 'clip');
  await writeFile(path.join(root, 'M4ROOT', 'THMBNL', 'C0001T01.JPG'), 'thumbnail');
  await writeFile(path.join(root, 'M4ROOT', 'SUB', 'C0001S03.MP4'), 'proxy');
  await mkdir(path.join(root, 'SUB'));
  await writeFile(path.join(root, 'SUB', 'DSC0009.JPG'), 'a real folder named SUB');

  const catalog = new Catalog(root);
  const photos = await catalog.refresh();

  assert.equal(photos.length, 6);
  assert.deepEqual(photos.filter((photo) => !photo.folder.startsWith('活動相簿')).map((photo) => photo.name).sort(), ['C0001.MP4', 'DSC0009.JPG']);
  assert.equal(catalog.cacheValidationEpoch, Date.parse(catalog.state.lastScan));
  const raw = photos.find((photo) => photo.name === 'DSC0001.ARW');
  const jpeg = photos.find((photo) => photo.name === 'DSC0001.jpg');
  const video = photos.find((photo) => photo.name === 'C0003.MP4');
  assert.notEqual(raw.id, jpeg.id);
  assert.equal(raw.captureGroupId, jpeg.captureGroupId);
  assert.equal(raw.relatedCount, 2);
  assert.equal(raw.mediaType, 'raw');
  assert.equal(raw.format, 'ARW');
  assert.equal(jpeg.mediaType, 'jpeg');
  assert.equal(video.mediaType, 'video');
  assert.equal(catalog.list({ mediaType: 'video' }).total, 2);
  assert.equal(catalog.sourcePath(catalog.get(raw.id)), path.join(album, 'DSC0001.ARW'));
  const portableAssets = catalog.assetsForFolder('活動相簿');
  assert.equal(portableAssets.length, 4);
  assert.equal(portableAssets.find((asset) => asset.id === raw.id).relativePath, '活動相簿/DSC0001.ARW');
  assert.throws(() => catalog.assetsForFolder(''), /folder is required/);

  const stableIds = new Map(photos.map((photo) => [photo.name, photo.id]));
  const rescanned = await catalog.refresh();
  assert.deepEqual(new Map(rescanned.map((photo) => [photo.name, photo.id])), stableIds);
  catalog.close();
});

test('migrates a grouped v1 catalog into independent assets and records recipe ownership', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-catalog-v1-'));
  const root = path.join(temporary, 'library');
  const databasePath = path.join(temporary, 'catalog.sqlite');
  await mkdir(path.join(root, '活動'), { recursive: true });
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE photos (
      root_key TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, folder TEXT NOT NULL,
      raw TEXT, jpeg TEXT, seen_generation TEXT NOT NULL, PRIMARY KEY (root_key, id)
    );
  `);
  const oldId = legacyGroupedId('活動', 'DSC0001');
  database.prepare(`
    INSERT INTO photos (root_key, id, name, folder, raw, jpeg, seen_generation)
    VALUES (?, ?, 'DSC0001', '活動', '活動/DSC0001.ARW', '活動/DSC0001.JPG', 'old-generation')
  `).run(catalogRootKey(root), oldId);
  database.close();

  const catalog = new Catalog(root, { databasePath });
  const assets = catalog.list().photos;
  assert.equal(assets.length, 2);
  assert.deepEqual(catalog.recipeIdMigrations().map((item) => ({ ...item })), [{
    oldId,
    newId: mediaId('活動/DSC0001.ARW'),
  }]);
  assert.equal(assets.find((asset) => asset.mediaType === 'raw').id, mediaId('活動/DSC0001.ARW'));
  catalog.close();
});

test('builds Taipei time slices and filters a folder by an exact capture range', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-time-slices-'));
  const album = path.join(root, '隨手拍', '2026 07-08');
  await mkdir(album, { recursive: true });
  await writeFile(path.join(album, 'one.JPG'), 'one');
  await writeFile(path.join(album, 'two.JPG'), 'two');
  await writeFile(path.join(album, 'three.JPG'), 'three');
  const catalog = new Catalog(root);
  const assets = await catalog.refresh();
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  catalog.recordCaptureMetadata(byName.get('one.JPG').id, {
    capturedAt: '2026-08-10T10:01:00.000Z', confidence: 'high',
    cameraMake: 'Ricoh', cameraModel: 'GR III', focalLength: 18.3,
    exposureTime: '0.008', aperture: 2.8, iso: 800,
    gpsLatitude: 25.0268, gpsLongitude: 121.5434,
  });
  catalog.recordCaptureMetadata(byName.get('two.JPG').id, { capturedAt: '2026-08-10T10:14:00.000Z', confidence: 'high' });
  catalog.recordCaptureMetadata(byName.get('three.JPG').id, { capturedAt: '2026-08-10T10:16:00.000Z', confidence: 'high' });

  const slices = catalog.timeSlices('隨手拍/2026 07-08', 15);
  assert.deepEqual(slices.slices.map(({ start, end, count }) => ({ start, end, count })), [
    { start: '2026-08-10T10:00:00.000Z', end: '2026-08-10T10:15:00.000Z', count: 2 },
    { start: '2026-08-10T10:15:00.000Z', end: '2026-08-10T10:30:00.000Z', count: 1 },
  ]);
  assert.equal(catalog.list({
    folder: '隨手拍/2026 07-08',
    capturedFrom: slices.slices[1].start,
    capturedTo: slices.slices[1].end,
  }).total, 1);
  assert.equal(catalog.list({
    folder: '隨手拍/2026 07-08',
    capturedRanges: slices.slices.map(({ start, end }) => ({ from: start, to: end })),
  }).total, 3);
  assert.equal(catalog.list({
    folder: '隨手拍/2026 07-08',
    capturedRanges: [{ from: slices.slices[0].start, to: slices.slices[0].end }],
  }).total, 2);
  assert.deepEqual(catalog.folders().map((folder) => ({
    folder: folder.folder, workflow: folder.workflow, namingStatus: folder.namingStatus, count: folder.count,
  })), [{
    folder: '隨手拍/2026 07-08', workflow: '隨手拍', namingStatus: 'valid', count: 3,
  }]);
  assert.equal(catalog.list({ workflow: '隨手拍' }).total, 3);
  assert.equal(catalog.list({ cameraModel: 'GR III' }).total, 1);
  const indexed = catalog.get(byName.get('one.JPG').id);
  assert.equal(indexed.exposureTime, '0.008');
  assert.equal(indexed.aperture, 2.8);
  assert.equal(indexed.iso, 800);
  assert.deepEqual(indexed.sourceGps, { latitude: 25.0268, longitude: 121.5434 });
  assert.equal(catalog.list({ format: 'JPG' }).total, 3);
  assert.equal(catalog.list({ mediaIds: [byName.get('one.JPG').id] }).total, 1);
  assert.deepEqual(catalog.facets().cameras.map((camera) => ({ ...camera })), [
    { model: 'GR III', count: 1 },
  ]);
  catalog.close();
});

test('filters photos by common focal-length classes and reports their counts', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-focal-'));
  const album = path.join(root, '活動', '20261101');
  await mkdir(album, { recursive: true });
  const focals = { 'a.JPG': 16, 'b.JPG': 35, 'c.JPG': 50, 'd.JPG': 85, 'e.JPG': 135, 'f.JPG': 300, 'g.JPG': null };
  for (const name of Object.keys(focals)) await writeFile(path.join(album, name), name);
  await writeFile(path.join(album, 'C0001.MP4'), 'video');
  const catalog = new Catalog(root);
  context.after(async () => { catalog.close(); await rm(root, { recursive: true, force: true }); });
  const assets = await catalog.refresh();
  for (const asset of assets) {
    if (asset.mediaType === 'video') continue;
    catalog.recordCaptureMetadata(asset.id, { confidence: 'high', focalLength: focals[asset.name] ?? undefined });
  }
  const names = (focalRange) => catalog.list({ focalRange }).photos.map((photo) => photo.name).sort();
  assert.deepEqual(names('ultra-wide'), ['a.JPG']);
  assert.deepEqual(names('wide'), ['b.JPG']);
  assert.deepEqual(names('normal'), ['c.JPG']);
  assert.deepEqual(names('portrait'), ['d.JPG']);
  assert.deepEqual(names('telephoto'), ['e.JPG']);
  assert.deepEqual(names('super-telephoto'), ['f.JPG']);
  assert.deepEqual(names('unknown'), ['g.JPG']);
  assert.throws(() => catalog.list({ focalRange: 'fisheye' }), /Unknown focal range/);
  assert.deepEqual(catalog.facets().focalRanges.map(({ id, count }) => ({ id, count })), [
    { id: 'ultra-wide', count: 1 }, { id: 'wide', count: 1 }, { id: 'normal', count: 1 },
    { id: 'portrait', count: 1 }, { id: 'telephoto', count: 1 }, { id: 'super-telephoto', count: 1 },
    { id: 'unknown', count: 1 },
  ]);
});

test('classifies date folders under a dedicated Event root with trailing whitespace', async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-event-root-'));
  const root = path.join(temporary, 'Event ');
  const cardFolder = path.join(root, '20261007', 'DCIM', '10261007');
  await mkdir(cardFolder, { recursive: true });
  await writeFile(path.join(cardFolder, '7CR06243.ARW'), 'raw');
  const catalog = new Catalog(root);
  context.after(async () => { catalog.close(); await rm(temporary, { recursive: true, force: true }); });

  await catalog.refresh();

  assert.equal(catalog.list({ workflow: 'event' }).total, 1);
  assert.deepEqual(catalog.folders().map((folder) => ({
    folder: folder.folder,
    workflow: folder.workflow,
    namingStatus: folder.namingStatus,
  })), [{
    folder: '20261007/DCIM/10261007',
    workflow: 'event',
    namingStatus: 'valid',
  }]);
});

test('resumes an interrupted scan, paginates, searches, and retains an offline index', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-persistent-'));
  const root = path.join(temporary, 'library');
  const album = path.join(root, '活動相簿');
  const databasePath = path.join(temporary, 'catalog.sqlite');
  await mkdir(album, { recursive: true });
  for (let index = 1; index <= 5; index += 1) {
    await writeFile(path.join(album, `DSC${String(index).padStart(4, '0')}.ARW`), 'raw');
  }

  let catalog = new Catalog(root, { maxFiles: 2, databasePath });
  const firstBatch = await catalog.scanBatch({ restart: true });
  assert.equal(firstBatch.complete, false);
  assert.equal(firstBatch.count, 2);
  catalog.close();

  catalog = new Catalog(root, { maxFiles: 2, databasePath });
  let state = await catalog.scanBatch();
  while (!state.complete) state = await catalog.scanBatch();
  assert.equal(state.count, 5);

  const firstPage = catalog.list({ limit: 2 });
  const secondPage = catalog.list({ offset: 2, limit: 2 });
  assert.equal(firstPage.total, 5);
  assert.equal(firstPage.photos.length, 2);
  assert.equal(firstPage.hasMore, true);
  assert.equal(secondPage.photos.length, 2);
  assert.equal(catalog.list({ query: 'DSC0003' }).total, 1);

  await rm(path.join(album, 'DSC0005.ARW'));
  state = await catalog.scanBatch({ restart: true });
  while (!state.complete) state = await catalog.scanBatch();
  assert.equal(catalog.list().total, 4);

  const offlineRoot = `${root}-offline`;
  await rename(root, offlineRoot);
  await assert.rejects(() => catalog.scanBatch({ restart: true }));
  assert.equal(catalog.list().total, 4);

  await rename(offlineRoot, root);
  state = await catalog.scanBatch();
  while (!state.complete) state = await catalog.scanBatch();
  assert.equal(state.error, null);
  assert.equal(state.count, 4);
  assert.equal(catalog.list().total, 4);
  catalog.close();
});

test('keeps the last complete index during a mid-scan disconnect and resumes its generation', async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-disconnect-'));
  const root = path.join(temporary, 'library');
  const offlineRoot = path.join(temporary, 'library-offline');
  const album = path.join(root, 'event', '20261007');
  const databasePath = path.join(temporary, 'catalog.sqlite');
  await mkdir(album, { recursive: true });
  for (let index = 1; index <= 4; index += 1) {
    await writeFile(path.join(album, `DSC${String(index).padStart(4, '0')}.JPG`), `photo-${index}`);
  }
  const catalog = new Catalog(root, { maxFiles: 2, databasePath });
  context.after(async () => { catalog.close(); await rm(temporary, { recursive: true, force: true }); });
  await catalog.refresh();
  const completeGeneration = catalog.state.generation;
  assert.equal(catalog.list().total, 4);

  await writeFile(path.join(album, 'DSC0005.JPG'), 'photo-5');
  const partial = await catalog.scanBatch({ restart: true });
  assert.equal(partial.complete, false);
  assert.notEqual(partial.generation, completeGeneration);
  const interruptedGeneration = partial.generation;
  await rename(root, offlineRoot);
  await assert.rejects(() => catalog.scanBatch(), { code: 'ENOENT' });
  assert.match(catalog.state.error, /ENOENT|no such file/iu);
  assert.ok(catalog.list().total >= 4, 'the last complete index remains readable');

  await rename(offlineRoot, root);
  let resumed = await catalog.scanBatch();
  while (!resumed.complete) resumed = await catalog.scanBatch();
  assert.equal(resumed.generation, interruptedGeneration);
  assert.equal(resumed.error, null);
  assert.equal(catalog.list().total, 5);
});

test('catalog listing can exclude hidden media ids', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-catalog-hidden-'));
  for (const name of ['A0001.ARW', 'A0002.ARW', 'A0003.ARW']) await writeFile(path.join(root, name), 'raw');
  const catalog = new Catalog(root);
  const photos = await catalog.refresh();
  const hidden = photos.find((photo) => photo.name === 'A0002.ARW').id;
  const visible = catalog.list({ excludeIds: [hidden] });
  assert.equal(visible.total, 2);
  assert.ok(!visible.photos.some((photo) => photo.id === hidden));
  assert.equal(catalog.list({ mediaIds: [hidden], excludeIds: [] }).total, 1);
  assert.equal(catalog.list().total, 3);
});

test('indexes effective edit state for filtering and folder progress', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-catalog-edits-'));
  const album = path.join(root, '20261017');
  await mkdir(album);
  await writeFile(path.join(album, 'A0001.ARW'), 'raw-one');
  await writeFile(path.join(album, 'A0002.ARW'), 'raw-two');
  await writeFile(path.join(album, 'A0002.JPG'), 'jpeg-two');
  const catalog = new Catalog(root);
  const photos = await catalog.refresh();
  const edited = photos.find((photo) => photo.name === 'A0001.ARW');

  assert.equal(catalog.setEditState(edited.id, { isEdited: true, updatedAt: '2026-10-17T00:00:00.000Z' }), true);
  const editedPage = catalog.list({ editState: 'edited' });
  const uneditedPage = catalog.list({ editState: 'unedited' });
  assert.equal(editedPage.total, 1);
  assert.equal(editedPage.photos[0].editState, 'edited');
  assert.equal(editedPage.photos[0].editedAt, '2026-10-17T00:00:00.000Z');
  assert.equal(uneditedPage.total, 1);
  assert.deepEqual(catalog.list().editCounts, { editable: 2, edited: 1, unedited: 1 });
  assert.deepEqual(
    (({ editable, edited: editedCount, unedited }) => ({ editable, edited: editedCount, unedited }))(catalog.folders()[0]),
    { editable: 2, edited: 1, unedited: 1 },
  );
  assert.throws(() => catalog.list({ editState: 'unknown' }), /editState/);
  catalog.close();
});

test('prioritizes the newest folder when background metadata is pending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-metadata-order-'));
  await mkdir(path.join(root, '20250101'));
  await mkdir(path.join(root, '20261016'));
  await writeFile(path.join(root, '20250101', 'old.JPG'), 'old');
  await writeFile(path.join(root, '20261016', 'new.JPG'), 'new');
  const catalog = new Catalog(root);

  await catalog.refresh();

  assert.equal(catalog.pendingMetadata(1)[0].folder, '20261016');
  catalog.close();
});

test('holds a scan that would wipe the index after an empty mount point and resumes once remounted', async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-removal-guard-'));
  const root = path.join(temporary, 'library');
  const mounted = path.join(temporary, 'library-mounted');
  const databasePath = path.join(temporary, 'catalog.sqlite');
  await mkdir(path.join(root, 'event'), { recursive: true });
  for (let index = 1; index <= 3; index += 1) {
    await writeFile(path.join(root, 'event', `DSC${index}.JPG`), `photo-${index}`);
  }
  let catalog = new Catalog(root, { databasePath });
  context.after(async () => { catalog.close(); await rm(temporary, { recursive: true, force: true }); });
  await catalog.refresh();
  const lastScan = catalog.state.lastScan;

  // Reboot before SMB reconnects: the mount point exists but is empty.
  await rename(root, mounted);
  await mkdir(root);
  await catalog.refresh();
  const held = catalog.state;
  assert.equal(held.complete, false);
  assert.deepEqual({ removed: held.removalHold.removed, seen: held.removalHold.seen }, { removed: 3, seen: 0 });
  assert.match(held.error, /疑似來源未正確掛載/u);
  assert.equal(held.lastScan, lastScan);
  assert.equal(catalog.list().total, 3, 'the previous index stays readable');

  // The hold survives a service restart and re-evaluating the same generation.
  catalog.close();
  catalog = new Catalog(root, { databasePath });
  assert.equal((await catalog.scanBatch()).removalHold.removed, 3);
  assert.equal(catalog.confirmHeldRemovals('another-generation'), false);

  await rm(root, { recursive: true });
  await rename(mounted, root);
  await catalog.refresh();
  assert.equal(catalog.state.complete, true);
  assert.equal(catalog.state.removalHold, null);
  assert.equal(catalog.state.error, null);
  assert.equal(catalog.list().total, 3);
});

test('applies large removals only after explicit confirmation, small ones immediately', async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-removal-confirm-'));
  const root = path.join(temporary, 'library');
  await mkdir(path.join(root, 'a'), { recursive: true });
  await mkdir(path.join(root, 'b'), { recursive: true });
  for (let index = 1; index <= 4; index += 1) {
    await writeFile(path.join(root, 'a', `A${index}.JPG`), `a-${index}`);
    await writeFile(path.join(root, 'b', `B${index}.JPG`), `b-${index}`);
  }
  await writeFile(path.join(root, 'b', 'B5.JPG'), 'b-5');
  const catalog = new Catalog(root, { removalGuard: { minimumIndexed: 5, maximumFraction: 0.5 } });
  context.after(async () => { catalog.close(); await rm(temporary, { recursive: true, force: true }); });
  await catalog.refresh();
  assert.equal(catalog.list().total, 9);

  await rm(path.join(root, 'a', 'A1.JPG'));
  await catalog.refresh();
  assert.equal(catalog.state.complete, true);
  assert.equal(catalog.list().total, 8);

  await rm(path.join(root, 'b'), { recursive: true });
  await catalog.refresh();
  const held = catalog.state;
  assert.equal(held.removalHold.removed, 5);
  assert.equal(held.removalHold.seen, 3);
  assert.equal(catalog.list().total, 8);
  assert.equal(catalog.confirmHeldRemovals(held.generation), true);
  assert.equal(catalog.state.complete, true);
  assert.equal(catalog.state.removalHold, null);
  assert.equal(catalog.list().total, 3);
  assert.equal(catalog.confirmHeldRemovals(held.generation), false);
});

test('a parent folder can include every subfolder like Lightroom', async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-subfolders-'));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  for (const folder of ['20260721', '20260721/C2/直幅', '20260721/CR', '20260721_x', '2026072']) {
    await mkdir(path.join(temporary, folder), { recursive: true });
    await writeFile(path.join(temporary, folder, 'DSC0001.JPG'), folder);
  }
  const catalog = new Catalog(temporary);
  context.after(() => catalog.close());
  await catalog.refresh();
  assert.equal(catalog.list({ folder: '20260721' }).total, 1);
  const nested = catalog.list({ folder: '20260721', includeSubfolders: true });
  assert.deepEqual(nested.photos.map((photo) => photo.folder).sort(), ['20260721', '20260721/C2/直幅', '20260721/CR']);
  assert.equal(catalog.timeSlices('20260721', 60, { includeSubfolders: true }).total, 3);
  assert.equal(catalog.timeSlices('20260721').total, 1);
});

test('combines several folders and intersects facet and folder counts with every other filter', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-scope-'));
  const shots = {
    '活動/20261101/a.ARW': ['ILCE-7CR', 35], '活動/20261101/b.ARW': ['ILCE-7CR', 85],
    '活動/20261102/c.ARW': ['ILCE-7CM2', 85], '活動/20261102/d.JPG': ['ILCE-7CM2', 50],
    '活動/20261103/e.ARW': ['ILCE-7CR', 135],
  };
  for (const relative of Object.keys(shots)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), relative);
  }
  const catalog = new Catalog(root);
  context.after(async () => { catalog.close(); await rm(root, { recursive: true, force: true }); });
  for (const asset of await catalog.refresh()) {
    const [cameraModel, focalLength] = shots[asset.relativePath ?? `${asset.folder}/${asset.name}`];
    catalog.recordCaptureMetadata(asset.id, { confidence: 'high', cameraModel, focalLength });
  }
  const names = (filters) => catalog.list(filters).photos.map((photo) => photo.name).sort();
  const picked = ['活動/20261101', '活動/20261102'];

  assert.deepEqual(names({ folders: picked }), ['a.ARW', 'b.ARW', 'c.ARW', 'd.JPG']);
  assert.deepEqual(names({ folders: picked, focalRange: 'portrait' }), ['b.ARW', 'c.ARW']);
  assert.deepEqual(names({ folders: picked, focalRange: 'portrait', cameraModel: 'ILCE-7CR' }), ['b.ARW']);
  assert.deepEqual(names({ folders: ['活動'], includeSubfolders: true, cameraModel: 'ILCE-7CR' }), ['a.ARW', 'b.ARW', 'e.ARW']);

  // Facets: limited by folder and other facets, never by their own value.
  const facets = catalog.facets({ folders: picked, focalRange: 'portrait' });
  assert.deepEqual(facets.cameras.map(({ model, count }) => [model, count]), [['ILCE-7CM2', 1], ['ILCE-7CR', 1]]);
  assert.deepEqual(facets.focalRanges.map(({ id, count }) => [id, count]), [['wide', 1], ['normal', 1], ['portrait', 2]]);
  assert.deepEqual(facets.formats.map(({ format, count }) => [format, count]), [['ARW', 2]]);

  // Folder counts: every filter except the folder choice; empty folders remain.
  const folders = catalog.folders({ folders: picked, cameraModel: 'ILCE-7CR' });
  assert.deepEqual(folders.map(({ folder, count, allCount }) => [folder, count, allCount]), [
    ['活動/20261101', 2, 2], ['活動/20261102', 0, 2], ['活動/20261103', 1, 1],
  ]);
  assert.throws(() => catalog.list({ folders: Array.from({ length: 201 }, (_, index) => `f${index}`) }), /At most 200 folders/);
});

test('buckets focal lengths by their 35mm equivalent and re-reads photo metadata once for it', async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-focal35-'));
  const root = path.join(temporary, 'library');
  const databasePath = path.join(temporary, 'catalog.sqlite');
  await mkdir(path.join(root, '隨手拍', '2026 11-12'), { recursive: true });
  for (const name of ['phone.JPG', 'apsc.JPG', 'ff.ARW', 'clip.MP4']) {
    await writeFile(path.join(root, '隨手拍', '2026 11-12', name), name);
  }
  let catalog = new Catalog(root, { databasePath });
  context.after(async () => { catalog.close(); await rm(temporary, { recursive: true, force: true }); });
  const byName = new Map((await catalog.refresh()).map((asset) => [asset.name, asset]));
  catalog.recordCaptureMetadata(byName.get('phone.JPG').id, { confidence: 'high', focalLength: 6.86, focalLength35mm: 26 });
  catalog.recordCaptureMetadata(byName.get('apsc.JPG').id, { confidence: 'high', focalLength: 56, focalLength35mm: 84 });
  // Full frame without the tag: the recorded focal length is the equivalent.
  catalog.recordCaptureMetadata(byName.get('ff.ARW').id, { confidence: 'high', focalLength: 50 });
  catalog.recordCaptureMetadata(byName.get('clip.MP4').id, { confidence: 'high' });
  const names = (focalRange) => catalog.list({ focalRange }).photos.map((photo) => photo.name);
  assert.deepEqual(names('wide'), ['phone.JPG']);
  assert.deepEqual(names('portrait'), ['apsc.JPG']);
  assert.deepEqual(names('normal'), ['ff.ARW']);
  assert.deepEqual(names('ultra-wide'), []);
  assert.equal(catalog.get(byName.get('phone.JPG').id).focalLength35mm, 26);

  // A catalog from before v4 re-reads photos (not videos) for the new tag.
  catalog.db.prepare('UPDATE catalog_schema SET metadata_version = 3').run();
  catalog.close();
  catalog = new Catalog(root, { databasePath });
  const pending = catalog.db.prepare('SELECT name FROM photos WHERE metadata_indexed_at IS NULL ORDER BY name').all().map((row) => row.name);
  assert.deepEqual(pending, ['apsc.JPG', 'ff.ARW', 'phone.JPG']);
});
