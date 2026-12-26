import assert from 'node:assert/strict';
import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cacheArtifactIsFresh } from '../src/cache-freshness.js';
import { FsTimeoutError, VolumeProbe, withTimeout } from '../src/fs-watchdog.js';
import { libraryStatus } from '../src/library-status.js';

const never = () => new Promise(() => {});

test('withTimeout rejects a call that never returns, and passes through one that does', async () => {
  await assert.rejects(withTimeout(never(), 20, '快取磁碟'), (error) => error instanceof FsTimeoutError && error.code === 'ETIMEDOUT_FS');
  assert.equal(await withTimeout(Promise.resolve(7), 20), 7);
});

test('a stuck library is reported offline quickly and is not probed again while stuck', async () => {
  let opens = 0;
  const open = () => { opens += 1; return never(); };
  const started = Date.now();
  const first = await libraryStatus('/Volumes/stuck/Event', { timeoutMs: 30, open });
  assert.equal(first.online, false);
  assert.match(first.error, /沒有回應/u);
  assert.ok(Date.now() - started < 1000);
  const second = await libraryStatus('/Volumes/stuck/Event', { timeoutMs: 30, open });
  assert.equal(second.online, false);
  assert.equal(opens, 1, 'no second opendir while the first is still pending');
});

test('volume probe marks a hanging disk stuck, keeps one probe in flight, and snapshots without disk access', async () => {
  let opens = 0;
  const probe = new VolumeProbe([
    { name: 'cache', path: '/Volumes/Cache' },
    { name: 'data', path: '/tmp' },
  ], {
    timeoutMs: 30,
    open: (dir) => { opens += 1; return dir === '/Volumes/Cache' ? never() : Promise.resolve({ close: async () => {} }); },
  });
  assert.deepEqual(probe.snapshot().map((v) => v.state), ['unknown', 'unknown']);
  const results = await probe.probeAll();
  assert.deepEqual(results.map((v) => v.state), ['stuck', 'ok']);
  await probe.probeAll();
  assert.equal(opens, 3, 'the hanging cache disk is not opened again');
  assert.deepEqual(probe.snapshot().map((v) => v.state), ['stuck', 'ok']);
});

test('cache checks fail fast on a hung disk and never wait for the timestamp touch', async () => {
  await assert.rejects(
    cacheArtifactIsFresh('/Volumes/Cache/x.jpg', '/Volumes/NAS/x.ARW', { statFile: never, timeoutMs: 30 }),
    /快取磁碟 沒有回應/u,
  );
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-touch-'));
  const source = path.join(root, 'a.ARW');
  const output = path.join(root, 'a.jpg');
  await writeFile(source, 's');
  await writeFile(output, 'o');
  const started = Date.now();
  const fresh = await cacheArtifactIsFresh(output, source, {
    validatedAfter: (await stat(output)).mtimeMs + 1000, touchFile: never, timeoutMs: 1000,
  });
  assert.equal(fresh, true);
  assert.ok(Date.now() - started < 500, 'did not wait for the hanging touch');
});

test('concurrent library checks share one probe instead of reporting offline', async () => {
  let opens = 0;
  const open = () => { opens += 1; return new Promise((resolve) => setTimeout(() => resolve({ close: async () => {} }), 60)); };
  const results = await Promise.all([1, 2, 3].map(() => libraryStatus('/Volumes/slow-nas/Event', { timeoutMs: 1000, open })));
  assert.deepEqual(results.map((r) => r.online), [true, true, true]);
  assert.equal(opens, 1);
});

test('background touches are bounded on a hung disk', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-touch-cap-'));
  let touches = 0;
  for (let index = 0; index < 20; index += 1) {
    const output = path.join(root, `p${index % 10}.jpg`);
    await writeFile(output, 'o');
    await cacheArtifactIsFresh(output, output, {
      validatedAfter: Date.now() + 1000, touchFile: () => { touches += 1; return never(); }, timeoutMs: 1000,
    });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(touches <= 4, `${touches} touches in flight`);
});

test('a volume that comes back after being stuck is shown recovered at once', async () => {
  let release;
  const probe = new VolumeProbe([{ name: 'cache', path: '/Volumes/Cache' }], {
    timeoutMs: 20,
    open: () => new Promise((resolve) => { release = () => resolve({ close: async () => {} }); }),
  });
  assert.equal((await probe.probe(probe.volumes[0])).state, 'stuck');
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.notEqual(probe.snapshot()[0].state, 'stuck');
});

test('a hung cache disk is named in the error, not the photo source', async () => {
  const { messageFor } = await import('../src/library-status.js');
  const error = await cacheArtifactIsFresh('/Volumes/Cache/x.jpg', '/x', { statFile: never, timeoutMs: 20 }).catch((e) => e);
  assert.match(messageFor(error), /^快取磁碟/u);
});

test('100% detail preview measures the Whites p99 before queueing, so it cannot wait on itself', async () => {
  const { PrecisePreviewRenderer } = await import('../src/precise-preview.js');
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-detail-p99-'));
  const seen = [];
  const renderer = new PrecisePreviewRenderer({
    projectRoot: root, dataRoot: root, cacheRoot: root,
    executable: '/usr/bin/false',
    colorLayer: async (recipe, metadata, options) => { seen.push(options); return { pp3: '', files: [] }; },
    // Like the server: measuring p99 needs a look base, which runs on lookQueue.
    toneP99For: () => renderer.lookQueue.then(() => 0.93),
  });
  const item = { id: 'photo_detail_1', raw: true };
  const catalog = { sourcePath: () => path.join(root, 'x.ARW'), state: {} };
  const metadata = { Model: 'ILCE-7CR', ImageWidth: 4000, ImageHeight: 3000, SonyRawImageSize: '4000x3000' };
  const settled = await Promise.race([
    renderer.renderDetail(catalog, item, { profile: 'FL', whites: 50 }, metadata, { x: 0.5, y: 0.5 }).then(() => 'done', () => 'done'),
    new Promise((resolve) => { setTimeout(() => resolve('stuck'), 3000).unref(); }),
  ]);
  assert.equal(settled, 'done');
  assert.ok(seen.every((options) => options.toneP99 === 0.93 && !('photoId' in options)), JSON.stringify(seen));
});
