import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { refineGroupsByVisualSimilarity } from '../src/similar-groups.js';
import {
  featureFromGrayscale, hammingDistance, previewIdentity, SimilarityFeatureStore,
} from '../src/similarity-features.js';

test('extracts deterministic pHash, exposure, and sharpness signals from grayscale pixels', () => {
  const gradient = Uint8Array.from({ length: 64 * 64 }, (_, index) => (index % 64) * 4);
  const flat = new Uint8Array(64 * 64).fill(128);
  const edge = Uint8Array.from({ length: 64 * 64 }, (_, index) => (index % 2) * 255);
  const first = featureFromGrayscale(gradient);

  assert.equal(first.pHash, featureFromGrayscale(gradient).pHash);
  assert.equal(first.pHash.length, 16);
  assert.equal(hammingDistance(first.pHash, first.pHash), 0);
  assert.equal(featureFromGrayscale(flat).sharpness, 0);
  assert.ok(featureFromGrayscale(edge).sharpness > first.sharpness);
  assert.ok(first.meanLuma > 100 && first.meanLuma < 150);
});

test('persists only a matching proxy identity and replaces stale features', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lr-film-similarity-feature-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new SimilarityFeatureStore(path.join(directory, 'features.sqlite'));
  context.after(() => store.close());
  const feature = featureFromGrayscale(new Uint8Array(64 * 64).fill(80));

  store.save('media-one', 'preview:one', feature);
  assert.equal(store.get('media-one', 'preview:one').pHash, feature.pHash);
  assert.equal(store.get('media-one', 'preview:old'), null);
  const replacement = { ...feature, pHash: 'ffffffffffffffff', sharpness: 42 };
  store.save('media-one', 'preview:two', replacement);
  assert.equal(store.get('media-one', 'preview:one'), null);
  assert.equal(store.get('media-one', 'preview:two').sharpness, 42);
});

test('proxy identity follows JPEG bytes rather than cache-validation mtime', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lr-film-preview-identity-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const preview = path.join(directory, 'preview.jpg');
  await writeFile(preview, 'same proxy pixels');
  const before = await previewIdentity(preview);
  await utimes(preview, new Date(), new Date(Date.now() + 60_000));
  assert.equal(await previewIdentity(preview), before);
  await writeFile(preview, 'different proxy pixels');
  assert.notEqual(await previewIdentity(preview), before);
});

test('splits metadata candidates at visually different frames and exposes quality signals', () => {
  const captures = ['one', 'two', 'three', 'four'].map((id, index) => ({
    captureId: `capture-${id}`, primaryMediaId: id, assetIds: [id],
    capturedAt: new Date(Date.parse('2026-10-18T01:00:00Z') + index * 1000).toISOString(),
  }));
  const candidates = {
    version: 1, analysis: 'metadata-candidates', captureCount: 4,
    groups: [{
      id: 'parent', reasons: ['same-folder'], confidence: 'high', captures,
      captureCount: 4, assetCount: 4, startedAt: captures[0].capturedAt,
      endedAt: captures.at(-1).capturedAt, spanSeconds: 3, maximumGapSeconds: 1,
    }],
  };
  const base = { sharpness: 10, meanLuma: 100, darkClipFraction: 0, brightClipFraction: 0 };
  const result = refineGroupsByVisualSimilarity(candidates, new Map([
    ['one', { ...base, pHash: '0000000000000000' }],
    ['two', { ...base, pHash: '0000000000000003', sharpness: 20 }],
    ['three', { ...base, pHash: 'ffffffffffffffff' }],
    ['four', { ...base, pHash: 'fffffffffffffffc' }],
  ]), { maximumHammingDistance: 4 });

  assert.equal(result.analysis, 'proxy-visual-v1');
  assert.equal(result.groupCount, 2);
  assert.deepEqual(result.groups.map((group) => group.captures.map((capture) => capture.primaryMediaId)), [
    ['one', 'two'], ['three', 'four'],
  ]);
  assert.equal(result.groups[0].captures[1].qualitySignals.proxySharpness, 20);
  assert.equal(result.groups[0].maximumVisualDistance, 2);
});

