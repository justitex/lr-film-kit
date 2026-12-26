import assert from 'node:assert/strict';
import test from 'node:test';
import { Catalog, LIBRARY_SORTS } from '../src/catalog.js';

function library() {
  const catalog = new Catalog('/nonexistent-library', { databasePath: ':memory:' });
  const insert = catalog.db.prepare(`
    INSERT INTO photos (root_key, id, capture_group_id, name, stem, folder, relative_path, media_type, extension, seen_generation, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'raw', '.arw', 'g', ?)
  `);
  const rows = [
    ['photo-b001', 'b.ARW', 'day1', '2026-11-20T03:00:00.000Z'],
    ['photo-a001', 'A.ARW', 'day2', '2026-11-21T03:00:00.000Z'],
    ['photo-c001', 'c.ARW', 'day1', null],
    ['photo-d001', 'd.ARW', 'day2', '2026-11-19T03:00:00.000Z'],
  ];
  for (const [id, name, folder, at] of rows) insert.run(catalog.rootKey, id, id, name, name.split('.')[0], folder, `${folder}/${name}`, at);
  return catalog;
}

test('library sorts: time both ways, file name, and stable pages', () => {
  const catalog = library();
  const ids = (sort, extra = {}) => catalog.list({ sort, limit: 10, ...extra }).photos.map((photo) => photo.id);
  assert.deepEqual(ids('time-desc'), ['photo-a001', 'photo-b001', 'photo-d001', 'photo-c001'], 'no capture time last');
  assert.deepEqual(ids('time-asc'), ['photo-d001', 'photo-b001', 'photo-a001', 'photo-c001'], 'no capture time last');
  assert.deepEqual(ids('name'), ['photo-a001', 'photo-b001', 'photo-c001', 'photo-d001'], 'case-insensitive');
  // Pages of 1 add up to the whole order with no repeats.
  const paged = [0, 1, 2, 3].map((offset) => catalog.list({ sort: 'time-asc', offset, limit: 1 }).photos[0].id);
  assert.deepEqual(paged, ids('time-asc'));
  assert.deepEqual(catalog.orderingRows({ folder: 'day1' }).map((row) => row.id).sort(), ['photo-b001', 'photo-c001']);
  assert.ok(LIBRARY_SORTS.includes('rating'));
  catalog.close();
});
