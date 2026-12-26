import assert from 'node:assert/strict';
import test from 'node:test';
import { markerXmp, portabilityManifest, sidecarNameFor } from '../src/portability.js';

const raw = {
  id: 'media-raw-0001',
  captureGroupId: 'capture-group-0001',
  name: 'DSC&0001.ARW',
  stem: 'DSC&0001',
  folder: 'event/20261007',
  relativePath: 'event/20261007/DSC&0001.ARW',
  mediaType: 'raw',
  format: 'ARW',
  capturedAt: '2026-10-07T04:00:00.000Z',
  capturedAtSource: 'DateTimeOriginal',
  captureTimezone: 'Asia/Taipei',
  cameraMake: 'SONY',
  cameraModel: 'ILCE-7CR',
  lensModel: 'FE 35mm F1.4 GM',
  focalLength: 35,
};

const picked = {
  mediaId: raw.id,
  flag: 'pick',
  rating: 5,
  color: 'blue',
  versions: { flag: 3, rating: 2, color: 1 },
  updatedAt: '2026-10-07T12:05:00.000Z',
};

test('generates a bounded photo XMP with Adobe rating, label, and modern pick metadata', () => {
  const xmp = markerXmp(raw, picked, { generatedAt: '2026-10-07T12:10:00.000Z' });
  assert.match(xmp, /xmp:Rating="5"/);
  assert.match(xmp, /xmp:Label="Blue"/);
  assert.match(xmp, /xmpDM:pick="1"/);
  assert.match(xmp, /xmpDM:good="True"/);
  assert.match(xmp, /photoshop:SidecarForExtension="ARW"/);
  assert.match(xmp, /lrfilm:SourceRelativePath="event\/20261007\/DSC&amp;0001\.ARW"/);
  assert.equal(sidecarNameFor(raw), 'DSC&0001.xmp');
});

test('keeps reject and star rating independent and rejects video XMP generation', () => {
  const xmp = markerXmp(raw, { ...picked, flag: 'reject', rating: 2, color: 'none' });
  assert.match(xmp, /xmp:Rating="2"/);
  assert.match(xmp, /xmpDM:pick="-1"/);
  assert.match(xmp, /xmpDM:good="False"/);
  assert.throws(() => markerXmp({ ...raw, mediaType: 'video' }, picked), /only generated for photos/);
});

test('builds a folder manifest that preserves independent photo and video markers', () => {
  const video = {
    ...raw,
    id: 'media-video-01',
    captureGroupId: 'capture-video-01',
    name: 'C0001.MP4',
    stem: 'C0001',
    relativePath: 'event/20261007/C0001.MP4',
    mediaType: 'video',
    format: 'MP4',
  };
  const markers = new Map([
    [raw.id, picked],
    [video.id, { ...picked, mediaId: video.id, flag: 'reject', rating: 1, color: 'red' }],
  ]);
  const reviews = new Map([[video.id, {
    mediaId: video.id,
    status: 'quarantined',
    rejectedAt: '2026-10-07T12:00:00.000Z',
    quarantinedAt: '2026-10-07T12:01:00.000Z',
    deleteEligibleAt: '2026-11-06T12:01:00.000Z',
  }]]);
  const manifest = portabilityManifest({
    assets: [video, raw],
    markerStates: markers,
    rejectReviews: reviews,
    scope: { type: 'folder', folder: raw.folder },
    generatedAt: '2026-10-07T12:10:00.000Z',
  });
  assert.deepEqual(manifest.counts, { total: 2, raw: 1, jpeg: 0, video: 1, picked: 1, rejected: 1 });
  assert.equal(manifest.policy.sourceFilesReadOnly, true);
  assert.equal(manifest.policy.sourceFilesIncluded, false);
  assert.equal(manifest.assets[0].portability.xmpSidecarName, null);
  assert.equal(manifest.assets[0].portability.xmpAssociation, 'json-manifest-only');
  assert.equal(manifest.assets[0].rejectReview.status, 'quarantined');
  assert.equal(manifest.assets[1].portability.checksumStatus, 'pending-package-build');
});
