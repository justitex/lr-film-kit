import assert from 'node:assert/strict';
import { mkdtemp, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cacheArtifactIsFresh, catalogValidationEpoch } from '../src/cache-freshness.js';

test('uses the last completed catalog scan as the cache validation epoch', () => {
  assert.equal(catalogValidationEpoch({ cacheValidationEpoch: 1792238400001 }), 1792238400001);
  assert.equal(catalogValidationEpoch({ state: { lastScan: '2026-10-17T12:00:00.000Z' } }), 1792238400000);
  assert.equal(catalogValidationEpoch({ state: { lastScan: null } }), 0);
});

test('a cache artifact validated after the catalog scan never stats the NAS source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-cache-fresh-'));
  const output = path.join(root, 'preview.jpg');
  await writeFile(output, 'cached JPEG');
  const outputStat = await stat(output);
  let sourceStats = 0;

  const fresh = await cacheArtifactIsFresh(output, '/network/offline/source.ARW', {
    validatedAfter: outputStat.mtimeMs - 1,
    statFile: async (file) => {
      if (file !== output) sourceStats += 1;
      return stat(file);
    },
  });

  assert.equal(fresh, true);
  assert.equal(sourceStats, 0);
});

test('the first hit after a rescan validates once and promotes later hits to local-only', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-cache-revalidate-'));
  const source = path.join(root, 'photo.ARW');
  const output = path.join(root, 'preview.jpg');
  await writeFile(source, 'source');
  await writeFile(output, 'cached JPEG');
  const old = new Date('2026-10-16T00:00:00.000Z');
  const sourceTime = new Date('2026-10-16T01:00:00.000Z');
  const outputTime = new Date('2026-10-16T02:00:00.000Z');
  const scanTime = new Date('2026-10-17T00:00:00.000Z');
  await utimes(source, sourceTime, sourceTime);
  await utimes(output, outputTime, outputTime);
  let sourceStats = 0;
  const statFile = async (file) => {
    if (file === source) sourceStats += 1;
    return stat(file);
  };

  // The touch that records the validation runs in the background (D-067);
  // wait for it before the second hit.
  let touched;
  const touchFile = (...args) => { touched = utimes(...args); return touched; };
  assert.equal(await cacheArtifactIsFresh(output, source, {
    validatedAfter: scanTime.getTime(), statFile, touchFile, now: () => scanTime,
  }), true);
  assert.equal(sourceStats, 1);
  await new Promise((resolve) => setImmediate(resolve));
  await touched;
  assert.equal(await cacheArtifactIsFresh(output, source, {
    validatedAfter: scanTime.getTime(), statFile,
  }), true);
  assert.equal(sourceStats, 1);
  assert.notEqual(old.getTime(), scanTime.getTime());
});

test('a source changed since the cached artifact still forces regeneration', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-cache-stale-'));
  const source = path.join(root, 'photo.ARW');
  const output = path.join(root, 'preview.jpg');
  await writeFile(source, 'source');
  await writeFile(output, 'cached JPEG');
  const outputTime = new Date('2026-10-16T01:00:00.000Z');
  const sourceTime = new Date('2026-10-16T02:00:00.000Z');
  const scanTime = new Date('2026-10-17T00:00:00.000Z');
  await utimes(output, outputTime, outputTime);
  await utimes(source, sourceTime, sourceTime);

  assert.equal(await cacheArtifactIsFresh(output, source, {
    validatedAfter: scanTime.getTime(),
  }), false);
});
