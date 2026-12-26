import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { normalizePreferences, PreferencesStore } from '../src/preferences.js';
import { buildTrashList } from '../src/trash-list.js';
import { checkItems, holdingFolderFor, validateList } from '../scripts/trash-rejected.js';

function sandbox() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'lr-film-trash-'));
  const library = path.join(root, 'photos');
  mkdirSync(path.join(library, '2025 01-02'), { recursive: true });
  return { root, library };
}

function photo(file, content = 'raw-bytes') {
  writeFileSync(file, content);
  utimesSync(file, new Date('2025-01-02T03:04:05Z'), new Date('2025-01-02T03:04:05Z'));
  return file;
}

test('preferences keep bounded numbers and persist them', async () => {
  const { root } = sandbox();
  const store = new PreferencesStore(root, { cacheMaxMb: 4096, videoCacheMaxMb: 2048 });
  assert.deepEqual(store.get(), { cacheMaxMb: 4096, videoCacheMaxMb: 2048, lrcXmpImport: false });
  await store.update({ cacheMaxMb: 8192 });
  assert.equal(new PreferencesStore(root, { cacheMaxMb: 4096, videoCacheMaxMb: 2048 }).get().cacheMaxMb, 8192);
  assert.throws(() => normalizePreferences({ cacheMaxMb: 10 }, { partial: true }), /between/u);
  assert.throws(() => normalizePreferences({ libraryRoot: '/' }, { partial: true }), /Unknown preference/u, 'paths are never a preference');
});

test('the trash list names only quarantined, eligible files with their size and time', async () => {
  const { library } = sandbox();
  const a = photo(path.join(library, '2025 01-02', 'A.ARW'));
  const b = photo(path.join(library, '2025 01-02', 'B.ARW'));
  const items = { a: { relativePath: '2025 01-02/A.ARW', path: a }, b: { relativePath: '2025 01-02/B.ARW', path: b } };
  const now = new Date('2026-12-26T00:00:00Z');
  const reviews = [
    { mediaId: 'a', status: 'quarantined', quarantinedAt: '2026-11-01T00:00:00Z', deleteEligibleAt: '2026-12-01T00:00:00Z' },
    { mediaId: 'b', status: 'quarantined', quarantinedAt: '2026-12-20T00:00:00Z', deleteEligibleAt: '2027-01-19T00:00:00Z' },
    { mediaId: 'gone', status: 'quarantined', quarantinedAt: '2026-11-01T00:00:00Z', deleteEligibleAt: '2026-12-01T00:00:00Z' },
  ];
  const resolve = (id) => (items[id] ? { item: items[id], path: items[id].path } : null);
  const eligible = await buildTrashList({ reviews, resolve, roots: [{ name: 'library', path: library }], now });
  assert.deepEqual(eligible.items.map((item) => item.mediaId), ['a']);
  assert.equal(eligible.items[0].size, 9);
  assert.equal(eligible.skipped[0].mediaId, 'gone');
  const all = await buildTrashList({ reviews, resolve, roots: [{ name: 'library', path: library }], now, scope: 'all' });
  assert.deepEqual(all.items.map((item) => item.mediaId), ['a', 'b']);
});

test('the trash script refuses stale, oversized or foreign lists', () => {
  const now = new Date('2026-12-26T00:00:00Z');
  const ok = { kind: 'lr-film-trash-list', version: 1, createdAt: '2026-12-25T00:00:00Z', roots: [{ path: '/x' }], items: [] };
  assert.deepEqual(validateList(ok, { now }), []);
  assert.match(validateList({ ...ok, createdAt: '2026-12-01T00:00:00Z' }, { now })[0], /7 天/u);
  assert.match(validateList({ ...ok, kind: 'something' }, { now })[0], /不是 LR film/u);
  assert.match(validateList({ ...ok, items: Array.from({ length: 501 }, () => ({})) }, { now })[0], /上限 500/u);
});

test('the trash script only accepts unchanged media files inside a listed photo source', async () => {
  const { root, library } = sandbox();
  const folder = path.join(library, '2025 01-02');
  const good = photo(path.join(folder, 'GOOD.ARW'));
  const changed = photo(path.join(folder, 'CHANGED.ARW'));
  const text = photo(path.join(folder, 'notes.txt'));
  const outside = photo(path.join(root, 'OUTSIDE.ARW'));
  const link = path.join(folder, 'LINK.ARW');
  symlinkSync(outside, link);
  const entry = (file) => {
    const info = lstatSync(file);
    return { mediaId: path.basename(file), path: file, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
  };
  const list = {
    roots: [{ name: 'library', path: library }],
    items: [entry(good), entry(changed), entry(text), entry(outside), { ...entry(outside), path: link }, entry(good),
      { mediaId: 'missing', path: path.join(folder, 'MISSING.ARW'), size: 1, mtimeMs: 1 }],
  };
  writeFileSync(changed, 'edited after the list was made');
  const { ready, rejected, roots } = checkItems(list);
  assert.deepEqual(ready.map((item) => path.basename(item.path)), ['GOOD.ARW']);
  const reasons = Object.fromEntries(rejected.map((entry2) => [path.basename(entry2.path), entry2.reason]));
  assert.match(reasons['CHANGED.ARW'], /改過/u);
  assert.match(reasons['notes.txt'], /不是照片/u);
  assert.match(reasons['OUTSIDE.ARW'], /照片來源之內/u);
  assert.match(reasons['LINK.ARW'], /捷徑/u);
  assert.match(reasons['GOOD.ARW'], /重複/u);
  assert.match(reasons['MISSING.ARW'], /不存在/u);

  const holding = holdingFolderFor(ready[0].root, '20261226-120000', roots);
  assert.equal(path.dirname(path.dirname(holding)), path.dirname(ready[0].root.real), 'batch folder sits beside the photo source');
  assert.throws(() => holdingFolderFor(ready[0].root, 'b', [...roots, { real: path.dirname(ready[0].root.real) }]), /照片來源裡面/u);
  assert.equal(readFileSync(good, 'utf8'), 'raw-bytes', 'checking never touches a file');
});
