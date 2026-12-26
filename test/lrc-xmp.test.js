import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseXmpMarkers, readJpegXmp, readTiffXmp, scanLrcXmp, applyLrcImport, undoLrcImport, latestImport } from '../src/lrc-xmp.js';
import { MarkerStore } from '../src/markers.js';
import { normalizePreferences, PreferencesStore } from '../src/preferences.js';

const sidecar = (attributes) => `<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description ${attributes}/></rdf:RDF></x:xmpmeta>`;

function jpegWithXmp(xml) {
  const namespace = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x08]), Buffer.from('Exif\0\0')]);
  const payload = Buffer.concat([namespace, Buffer.from(xml, 'utf8')]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, Buffer.from([0xff, 0xe1]), length, payload, Buffer.from([0xff, 0xda, 0x00, 0x02, 0x00, 0xff, 0xd9])]);
}

test('parseXmpMarkers reads ratings and colour labels in attribute, element and localised forms', () => {
  assert.deepEqual(parseXmpMarkers(sidecar('xmp:Rating="3" xmp:Label="Green"')), { rating: 3, color: 'green', unknownLabel: null });
  assert.deepEqual(parseXmpMarkers('<xmp:Rating>5</xmp:Rating><xmp:Label>紅色</xmp:Label>'), { rating: 5, color: 'red', unknownLabel: null });
  assert.deepEqual(parseXmpMarkers(sidecar('xmp:Rating="0" xmp:Label="蓝色"')), { rating: null, color: 'blue', unknownLabel: null });
  assert.deepEqual(parseXmpMarkers(sidecar('xmp:Rating="-1" xmp:Label="To Do"')), { rating: null, color: null, unknownLabel: 'To Do' });
  assert.deepEqual(parseXmpMarkers('no xmp here'), { rating: null, color: null, unknownLabel: null });
});

test('readJpegXmp finds the XMP packet after an EXIF segment and ignores non-JPEGs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lrc-jpeg-'));
  await writeFile(path.join(dir, 'a.jpg'), jpegWithXmp(sidecar('xmp:Rating="4"')));
  await writeFile(path.join(dir, 'b.jpg'), Buffer.from('not a jpeg'));
  assert.match(await readJpegXmp(path.join(dir, 'a.jpg')), /xmp:Rating="4"/);
  assert.equal(await readJpegXmp(path.join(dir, 'b.jpg')), null);
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lrc-scan-'));
  const folder = path.join(root, '2025 01-02');
  await mkdir(folder);
  const files = {
    'DSC00001.ARW': 'raw', 'DSC00001.xmp': sidecar('xmp:Rating="4" xmp:Label="Red"'),
    'DSC00002.ARW': 'raw', 'DSC00002.XMP': sidecar('xmp:Rating="2"'),
    'DSC00003.ARW': 'raw', 'DSC00003.xmp': sidecar('xmp:Label="Blue"'),
    'DSC00004.ARW': 'raw',
  };
  for (const [name, body] of Object.entries(files)) await writeFile(path.join(folder, name), body);
  // Same stem as a RAW sidecar: the JPEG must use its own embedded XMP only.
  await writeFile(path.join(folder, 'DSC00001.JPG'), jpegWithXmp(sidecar('xmp:Rating="1"')));
  await writeFile(path.join(folder, 'IMG0005.JPG'), jpegWithXmp(sidecar('xmp:Label="Yellow"')));
  const item = (id, name, mediaType) => ({ id, name, stem: name.replace(/\.[^.]+$/u, ''), extension: name.split('.').pop().toLowerCase(), mediaType, relativePath: `2025 01-02/${name}` });
  const candidates = [
    item('media-0001', 'DSC00001.ARW', 'raw'), item('media-0002', 'DSC00002.ARW', 'raw'),
    item('media-0003', 'DSC00003.ARW', 'raw'), item('media-0004', 'DSC00004.ARW', 'raw'),
    item('media-0011', 'DSC00001.JPG', 'jpeg'), item('media-0005', 'IMG0005.JPG', 'jpeg'),
  ];
  return { root, candidates, resolve: (entry) => path.join(root, entry.relativePath) };
}

function mark(markers, mediaId, field, value) {
  const state = markers.get(mediaId);
  markers.apply({ operationId: `op-${mediaId}-${field}-${Math.random().toString(36).slice(2)}`, mediaId, deviceId: 'test-device', field, value, baseVersion: state.versions[field] });
}

test('scan fills only empty fields, keeps LR film markings, and apply / undo round-trip', async () => {
  const { root, candidates, resolve } = await fixture();
  const markers = new MarkerStore();
  mark(markers, 'media-0002', 'rating', 5); // LR film already rated differently: kept
  mark(markers, 'media-0003', 'color', 'blue'); // already the same
  const scan = await scanLrcXmp({ candidates, resolve, current: (ids) => markers.getMany(ids) });
  assert.equal(scan.summary.sidecars, 3);
  assert.equal(scan.summary.embedded, 2);
  assert.equal(scan.summary.kept, 1);
  assert.equal(scan.summary.same, 1);
  const plan = scan.changes.map((change) => `${change.mediaId}:${change.field}=${change.value}`).sort();
  assert.deepEqual(plan, ['media-0001:color=red', 'media-0001:rating=4', 'media-0005:color=yellow', 'media-0011:rating=1']);

  // A field marked in LR film after the scan is left alone at apply time.
  mark(markers, 'media-0005', 'color', 'purple');
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'lrc-data-'));
  const applied = await applyLrcImport({ scan, markers, dataRoot });
  assert.equal(applied.applied, 3);
  assert.equal(applied.skipped, 1);
  assert.equal(markers.get('media-0001').rating, 4);
  assert.equal(markers.get('media-0001').color, 'red');
  assert.equal(markers.get('media-0001').flag, 'none');
  assert.equal(markers.get('media-0005').color, 'purple');
  assert.equal(markers.get('media-0002').rating, 5);
  const last = await latestImport(dataRoot);
  assert.equal(last.applied, 3);
  assert.equal(last.undoneAt, null);

  // Changed again after the import: undo keeps the newer LR film value.
  mark(markers, 'media-0011', 'rating', 3);
  const undone = await undoLrcImport({ importId: applied.importId, markers, dataRoot });
  assert.deepEqual(undone, { reverted: 2, kept: 1 });
  assert.equal(markers.get('media-0001').rating, 0);
  assert.equal(markers.get('media-0001').color, 'none');
  assert.equal(markers.get('media-0011').rating, 3);
  await assert.rejects(undoLrcImport({ importId: applied.importId, markers, dataRoot }), /已經復原/);
  assert.ok((await latestImport(dataRoot)).undoneAt);

  // Originals and sidecars are never written.
  assert.equal(await readFile(path.join(root, '2025 01-02', 'DSC00001.xmp'), 'utf8'), sidecar('xmp:Rating="4" xmp:Label="Red"'));
});

test('a stale scan is refused, and the switch is a boolean that defaults to off', async () => {
  const markers = new MarkerStore();
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'lrc-stale-'));
  const scan = { scanId: 'x', scannedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(), changes: [] };
  await assert.rejects(applyLrcImport({ scan, markers, dataRoot }), /超過 1 小時/);
  assert.deepEqual(normalizePreferences({ lrcXmpImport: true }, { partial: true }), { lrcXmpImport: true });
  assert.throws(() => normalizePreferences({ lrcXmpImport: 'yes' }, { partial: true }), /true or false/);
  const store = new PreferencesStore(dataRoot, { cacheMaxMb: 1024, videoCacheMaxMb: 512 });
  assert.equal(store.get().lrcXmpImport, false);
  assert.equal((await store.update({ lrcXmpImport: true })).lrcXmpImport, true);
  assert.equal(new PreferencesStore(dataRoot, { cacheMaxMb: 1024, videoCacheMaxMb: 512 }).get().lrcXmpImport, true);
});

function dngWithXmp(xml, little = true) {
  const xmp = Buffer.from(xml, 'utf8');
  const header = Buffer.alloc(8);
  const ifd = Buffer.alloc(2 + 2 * 12 + 4);
  const w16 = (b, v, at) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const w32 = (b, v, at) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
  header.write(little ? 'II' : 'MM', 0, 'latin1');
  w16(header, 42, 2); w32(header, 8, 4);
  w16(ifd, 2, 0);
  w16(ifd, 256, 2); w16(ifd, 4, 4); w32(ifd, 1, 6); w32(ifd, 100, 10); // ImageWidth
  w16(ifd, 700, 14); w16(ifd, 1, 16); w32(ifd, xmp.length, 18); w32(ifd, 8 + ifd.length, 22);
  return Buffer.concat([header, ifd, xmp]);
}

test('readTiffXmp reads tag 700 from a DNG in either byte order, and DNG scans use it', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lrc-dng-'));
  await mkdir(path.join(dir, 'f'));
  await writeFile(path.join(dir, 'f', 'A.DNG'), dngWithXmp(sidecar('xmp:Rating="5" xmp:Label="Purple"')));
  await writeFile(path.join(dir, 'f', 'B.dng'), dngWithXmp(sidecar('xmp:Rating="3"'), false));
  await writeFile(path.join(dir, 'f', 'C.dng'), Buffer.from('not a tiff at all'));
  assert.match(await readTiffXmp(path.join(dir, 'f', 'A.DNG')), /xmp:Rating="5"/);
  assert.match(await readTiffXmp(path.join(dir, 'f', 'B.dng')), /xmp:Rating="3"/);
  assert.equal(await readTiffXmp(path.join(dir, 'f', 'C.dng')), null);
  const item = (id, name) => ({ id, name, stem: name.split('.')[0], extension: name.split('.').pop(), mediaType: 'raw', relativePath: `f/${name}` });
  const markers = new MarkerStore();
  const scan = await scanLrcXmp({
    candidates: [item('media-dng1', 'A.DNG'), item('media-dng2', 'B.dng'), item('media-dng3', 'C.dng')],
    resolve: (entry) => path.join(dir, entry.relativePath), current: (ids) => markers.getMany(ids),
  });
  assert.equal(scan.summary.embedded, 2);
  assert.deepEqual(scan.changes.map((c) => `${c.mediaId}:${c.field}=${c.value}`).sort(), ['media-dng1:color=purple', 'media-dng1:rating=5', 'media-dng2:rating=3']);
});
