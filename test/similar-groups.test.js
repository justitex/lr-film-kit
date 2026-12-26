import assert from 'node:assert/strict';
import test from 'node:test';
import { groupBurstCandidates, limitGroupsToReference } from '../src/similar-groups.js';

function photo(id, seconds, overrides = {}) {
  const stem = overrides.stem ?? id;
  return {
    id,
    captureGroupId: overrides.captureGroupId ?? `capture-${stem}`,
    name: `${stem}.${overrides.mediaType === 'jpeg' ? 'JPG' : 'ARW'}`,
    folder: '20261018/DCIM/10061018',
    mediaType: 'raw',
    format: 'ARW',
    capturedAt: new Date(Date.parse('2026-10-18T01:00:00.000Z') + seconds * 1000).toISOString(),
    cameraMake: 'SONY',
    cameraModel: 'ILCE-7CR',
    focalLength: 50,
    ...overrides,
  };
}

test('groups nearby captures without treating RAW and JPEG as two photos', () => {
  const raw = photo('raw-1', 0, { captureGroupId: 'capture-1', stem: 'DSC0001' });
  const jpeg = photo('jpeg-1', 0, {
    captureGroupId: 'capture-1', stem: 'DSC0001', mediaType: 'jpeg', format: 'JPG',
  });
  const result = groupBurstCandidates([
    raw, jpeg, photo('raw-2', 0.8), photo('raw-3', 2.1), photo('raw-4', 20),
  ]);

  assert.equal(result.groupCount, 1);
  assert.equal(result.groups[0].captureCount, 3);
  assert.equal(result.groups[0].assetCount, 4);
  assert.deepEqual(result.groups[0].captures[0].assetIds, ['raw-1', 'jpeg-1']);
  assert.equal(result.groups[0].imageSimilarity, 'pending');
  assert.equal(result.destructiveActions, false);
});

test('does not bridge folders, cameras, focal-length jumps, or long continuous sequences', () => {
  const result = groupBurstCandidates([
    photo('a1', 0),
    photo('a2', 1),
    photo('telephoto', 2, { focalLength: 135 }),
    photo('other-camera', 3, { cameraModel: 'ILCE-7M4' }),
    photo('other-folder', 4, { folder: '20261018/DCIM/10161018' }),
    photo('b1', 40),
    photo('b2', 48),
    photo('b3', 56),
  ], { maximumSpanSeconds: 12 });

  assert.deepEqual(result.groups.map((group) => group.captures.map((capture) => capture.primaryMediaId)), [
    ['a1', 'a2'],
    ['b1', 'b2'],
  ]);
});

test('skips videos, undated assets, and unknown cameras and clamps unsafe settings', () => {
  const result = groupBurstCandidates([
    photo('video', 0, { mediaType: 'video', format: 'MP4' }),
    photo('undated', 0, { capturedAt: null }),
    photo('unknown-1', 1, { cameraMake: null, cameraModel: null }),
    photo('unknown-2', 2, { cameraMake: null, cameraModel: null }),
  ], { maximumGapSeconds: 999, maximumSpanSeconds: -10, minimumGroupSize: 1 });

  assert.equal(result.captureCount, 0);
  assert.equal(result.groupCount, 0);
  assert.deepEqual(result.options, {
    maximumGapSeconds: 30,
    maximumSpanSeconds: 1,
    minimumGroupSize: 2,
  });
});

test('a single reference keeps only its burst, including a RAW/JPEG sibling id', () => {
  const raw = photo('raw-a', 0, { captureGroupId: 'capture-a', stem: 'DSC0001' });
  const jpeg = photo('jpeg-a', 0, {
    captureGroupId: 'capture-a', stem: 'DSC0001', mediaType: 'jpeg', format: 'JPG',
  });
  const grouped = groupBurstCandidates([
    raw, jpeg, photo('raw-b', 1), photo('other-a', 40), photo('other-b', 41),
  ]);

  const result = limitGroupsToReference(grouped, 'jpeg-a');
  assert.equal(result.groupCount, 1);
  assert.equal(result.captureCount, 2);
  assert.deepEqual(result.groups[0].captures.map((capture) => capture.primaryMediaId), ['raw-a', 'raw-b']);
  assert.equal(limitGroupsToReference(grouped, 'missing').groupCount, 0);
});

