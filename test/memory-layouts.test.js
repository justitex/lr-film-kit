import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MemoryLayoutStore, decodePieces, normalizeLayout } from '../src/memory-layouts.js';

const jpeg = (size = 32) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size)]).toString('base64');

test('layouts keep only the fields needed to rebuild them', () => {
  const layout = normalizeLayout({
    photoIds: ['photo-aaaa', 'bad id', 'photo-bbbb'],
    templateKey: 't11', ratioKey: '12:5', platform: 'ig', gutterKey: 'thin', backgroundKey: 'black', harmony: false,
    adjusts: { 'photo-aaaa': { zoom: 9, cx: 0.3, cy: 2 }, stranger: { zoom: 2 } },
    signature: { enabled: true, text: '© x', image: 'data:image/png;base64,AAAA', position: 'tl' },
    day: '2026-11-20', extra: 'dropped',
  });
  assert.deepEqual(layout.photoIds, ['photo-aaaa', 'photo-bbbb']);
  assert.deepEqual(layout.adjusts, { 'photo-aaaa': { zoom: 4, cx: 0.3, cy: 1 } });
  assert.equal(layout.signature.image, undefined, 'the logo image is not stored');
  assert.equal(layout.harmony, false);
  assert.equal(layout.extra, undefined);
  assert.throws(() => normalizeLayout({ photoIds: [] }), /1–6/u);
  assert.throws(() => decodePieces([Buffer.from('not a jpeg').toString('base64')]), /JPEG/u);
  assert.throws(() => decodePieces([jpeg(), jpeg(), jpeg(), jpeg()]), /1–3/u);
});

test('saved layouts list newest first, serve their pieces, and delete cleanly', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-layouts-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = new MemoryLayoutStore(':memory:', path.join(root, 'memory-layouts'));
  const first = await store.save({ layout: { photoIds: ['photo-aaaa'], day: '2026-07-21' }, pieces: [jpeg()], width: 1080, height: 1350 });
  const second = await store.save({ title: '海邊', layout: { photoIds: ['photo-bbbb'] }, pieces: [jpeg(), jpeg(), jpeg()], width: 3240, height: 1350 });
  assert.equal(first.title, '2026-07-21 回憶');
  assert.deepEqual(store.list().map((item) => item.id), [second.id, first.id]);
  assert.equal(second.pieces, 3);
  assert.equal((await store.readPiece(second.id, 2))[0], 0xff);
  assert.equal(await store.readPiece(second.id, 3), null, 'no fourth piece');
  assert.equal(store.get('../etc'), null);
  assert.equal(await store.delete(second.id), true);
  assert.deepEqual(await readdir(path.join(root, 'memory-layouts')), [first.id]);
  await assert.rejects(store.save({ layout: { photoIds: ['photo-aaaa'] }, pieces: [jpeg()], width: 0, height: 10 }), /尺寸/u);
  store.close();
});
