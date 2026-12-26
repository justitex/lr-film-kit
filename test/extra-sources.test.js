import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Catalog, mediaId, normalizeExtraSources } from '../src/catalog.js';
import { assertOutputOutsideLibraries } from '../src/portability-worker.js';

const LABEL = 'Travel（外接硬碟）';

async function fixture(context) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'lr-film-extra-'));
  const primary = path.join(temporary, 'Event');
  const extra = path.join(temporary, 'mini', 'Travel');
  await mkdir(path.join(primary, '20261201 棚拍'), { recursive: true });
  for (let index = 1; index <= 3; index += 1) {
    await writeFile(path.join(primary, '20261201 棚拍', `DSC${index}.JPG`), `primary-${index}`);
  }
  await mkdir(path.join(extra, 'set A'), { recursive: true });
  await writeFile(path.join(extra, 'top.jpg'), 'extra-top');
  await writeFile(path.join(extra, 'set A', 'A1.ARW'), 'extra-raw');
  await writeFile(path.join(extra, 'set A', 'A1.JPG'), 'extra-jpeg');
  const cleanups = [];
  context.after(async () => {
    for (const cleanup of cleanups) cleanup();
    await rm(temporary, { recursive: true, force: true });
  });
  const open = (options = {}) => {
    const catalog = new Catalog(primary, {
      databasePath: path.join(temporary, 'catalog.sqlite'),
      extraSources: [{ label: LABEL, path: extra }],
      ...options,
    });
    cleanups.push(() => { try { catalog.close(); } catch {} });
    return catalog;
  };
  return { temporary, primary, extra, open };
}

test('indexes an extra source as one top-level folder and reads files from its own root', async (context) => {
  const { primary, extra, open } = await fixture(context);
  // A real folder in the library named like the label must not be merged in.
  await mkdir(path.join(primary, LABEL));
  await writeFile(path.join(primary, LABEL, 'impostor.jpg'), 'wrong');
  const catalog = open();
  await catalog.refresh();

  assert.equal(catalog.state.complete, true);
  assert.deepEqual(catalog.state.offlineSources, []);
  const photos = catalog.list({ limit: 100 }).photos;
  assert.equal(photos.length, 6);
  const top = photos.find((photo) => photo.name === 'top.jpg');
  assert.equal(top.folder, LABEL);
  assert.equal(top.id, mediaId(path.join(LABEL, 'top.jpg')));
  assert.equal(catalog.sourcePath(catalog.get(top.id)), path.join(extra, 'top.jpg'));
  const raw = photos.find((photo) => photo.name === 'A1.ARW');
  assert.equal(catalog.sourcePath(catalog.get(raw.id)), path.join(extra, 'set A', 'A1.ARW'));
  const nas = photos.find((photo) => photo.name === 'DSC1.JPG');
  assert.equal(catalog.sourcePath(catalog.get(nas.id)), path.join(primary, '20261201 棚拍', 'DSC1.JPG'));
  assert.equal(photos.some((photo) => photo.name === 'impostor.jpg'), false);

  // The Event workflow root keeps covering only its own folders.
  assert.equal(catalog.list({ workflow: 'event', limit: 100 }).photos.length, 3);
  assert.equal(catalog.list({ folder: LABEL, includeSubfolders: true, limit: 100 }).photos.length, 3);

  assert.throws(() => catalog.resolveRelative(`${LABEL}/../../escape.jpg`), /escapes/u);
  assert.deepEqual(catalog.roots, [primary, extra]);
  assert.equal(catalog.sourceFor(path.join(LABEL, 'set A')).root, extra);
  assert.equal(catalog.sourceFor('20261201 棚拍').label, null);
});

test('keeps an offline extra source untouched and indexes it again once it is back', async (context) => {
  const { extra, open } = await fixture(context);
  let online = true;
  const probeSource = async (root) => (root === extra && !online
    ? { online: false, error: '相片來源目前離線或尚未掛載' } : { online: true });
  const catalog = open({ probeSource });
  await catalog.refresh();
  assert.equal(catalog.list({ limit: 100 }).total, 6);

  online = false;
  const hidden = `${extra}-unmounted`;
  await rename(extra, hidden);
  await catalog.refresh();
  assert.equal(catalog.state.complete, true);
  assert.equal(catalog.state.removalHold, null);
  assert.deepEqual(catalog.state.offlineSources, [LABEL]);
  assert.equal(catalog.list({ limit: 100 }).total, 6, 'offline photos stay listed');

  await rename(hidden, extra);
  await writeFile(path.join(extra, 'set A', 'A2.JPG'), 'new while away');
  online = true;
  await catalog.refresh();
  assert.deepEqual(catalog.state.offlineSources, []);
  assert.equal(catalog.list({ limit: 100 }).total, 7);
});

test('holds the scan when one source comes back empty even if the other is full', async (context) => {
  const { primary, extra, open } = await fixture(context);
  for (let index = 4; index <= 40; index += 1) {
    await writeFile(path.join(primary, '20261201 棚拍', `DSC${index}.JPG`), `primary-${index}`);
  }
  const catalog = open();
  await catalog.refresh();
  assert.equal(catalog.list({ limit: 100 }).total, 43);

  // The share is reachable but its folder is empty (wrong mount): 3 of 43 would go.
  await rm(extra, { recursive: true });
  await mkdir(extra, { recursive: true });
  await catalog.refresh();
  const held = catalog.state;
  assert.equal(held.complete, false);
  assert.deepEqual({ removed: held.removalHold.removed, seen: held.removalHold.seen }, { removed: 3, seen: 0 });
  assert.match(held.error, /Travel/u);
  assert.equal(catalog.list({ limit: 100 }).total, 43);
  assert.equal(catalog.confirmHeldRemovals(held.generation), true);
  assert.equal(catalog.list({ limit: 100 }).total, 40);
});

test('rejects unsafe or overlapping extra source settings', () => {
  assert.throws(() => normalizeExtraSources([{ label: 'a/b', path: '/x' }]), /Invalid/u);
  assert.throws(() => normalizeExtraSources([{ label: '.hidden', path: '/x' }]), /Invalid/u);
  assert.throws(() => normalizeExtraSources([{ label: 'event', path: '/x' }]), /reserved/u);
  assert.throws(() => normalizeExtraSources([{ label: 'A', path: 'relative' }]), /absolute/u);
  assert.throws(() => normalizeExtraSources([{ label: 'A', path: '/x' }, { label: 'A', path: '/y' }]), /Duplicate/u);
  assert.throws(() => normalizeExtraSources([{ label: 'A', path: '/lib/sub' }], '/lib'), /overlaps/u);
  assert.throws(() => normalizeExtraSources([{ label: 'A', path: '/' }], '/lib'), /overlaps/u);
  assert.deepEqual(normalizeExtraSources([{ label: ' A ', path: '/x/' }], '/lib'), [{ label: 'A', root: '/x' }]);
});

test('export output may not land inside an extra source, and an offline one is skipped', async (context) => {
  const { temporary, primary, extra, open } = await fixture(context);
  const catalog = open();
  await assert.rejects(assertOutputOutsideLibraries(catalog, path.join(extra, 'out')), /outside/u);
  await assertOutputOutsideLibraries(catalog, path.join(temporary, 'outputs'));
  await rm(extra, { recursive: true });
  await assertOutputOutsideLibraries(catalog, path.join(temporary, 'outputs'));
  await assert.rejects(assertOutputOutsideLibraries(catalog, path.join(primary, 'out')), /outside/u);
});

test('each extra source is its own category in the folder list and the workflow filter', async (context) => {
  const { open } = await fixture(context);
  const catalog = open();
  await catalog.refresh();
  const records = catalog.folders();
  const extraFolders = records.filter((record) => record.folder.startsWith(LABEL));
  assert.ok(extraFolders.length >= 2);
  for (const record of extraFolders) {
    assert.equal(record.workflow, LABEL);
    assert.equal(record.namingStatus, 'unclassified');
  }
  assert.equal(catalog.list({ workflow: LABEL, limit: 100 }).photos.length, 3);
  assert.equal(catalog.list({ workflow: 'event', limit: 100 }).photos.length, 3);
  assert.equal(catalog.list({ limit: 100 }).photos.length, 6);
});
