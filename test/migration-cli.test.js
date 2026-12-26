import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const cli = path.resolve('scripts/lightroom-inventory.js');

function inventory(label, files) {
  return { schemaVersion: 1, label, counts: {
    files: files.length, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
  }, files };
}

test('inventory CLI leaves a durable report and exits 2 when Lightroom content is missing', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-migration-cli-'));
  const expectedPath = path.join(root, 'expected.json');
  const actualPath = path.join(root, 'actual.json');
  const reportPath = path.join(root, 'report.json');
  const body = 'original';
  const expected = inventory('Lightroom', [{ relativePath: 'photo.JPG', extension: 'JPG',
    bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }]);
  await writeFile(expectedPath, JSON.stringify(expected));
  await writeFile(actualPath, JSON.stringify(inventory('NAS', [])));
  context.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(() => execFileAsync(process.execPath,
    [cli, 'compare', expectedPath, actualPath, reportPath]), (error) => error.code === 2);
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(report.summary.missingFiles, 1);
  assert.equal(report.summary.expectedContentCovered, false);
});

test('inventory CLI refuses to overwrite an existing final inventory', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-migration-no-overwrite-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'inventory.json');
  await mkdir(source);
  await writeFile(path.join(source, 'photo.JPG'), 'photo');
  await writeFile(output, 'existing');
  context.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(() => execFileAsync(process.execPath,
    [cli, 'create', source, output, 'Test']), /Output already exists/u);
  assert.equal(await readFile(output, 'utf8'), 'existing');
});

test('inventory CLI builds and resolves album manifests without path coupling', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-album-cli-'));
  const inventoryPath = path.join(root, 'lightroom.json');
  const definitionsPath = path.join(root, 'albums.json');
  const manifestPath = path.join(root, 'album-manifest.json');
  const targetPath = path.join(root, 'nas.json');
  const reportPath = path.join(root, 'album-report.json');
  const body = 'photo';
  const digest = createHash('sha256').update(body).digest('hex');
  const sourceFile = { relativePath: 'Lightroom/photo.JPG', extension: 'JPG',
    bytes: body.length, sha256: digest };
  const targetFile = { ...sourceFile, relativePath: 'NAS/renamed.JPG' };
  await writeFile(inventoryPath, JSON.stringify(inventory('Lightroom', [sourceFile])));
  await writeFile(definitionsPath, JSON.stringify({ schemaVersion: 1, albums: [
    { id: 'favorites', name: '最愛', members: ['Lightroom/photo.JPG'] },
  ] }));
  await writeFile(targetPath, JSON.stringify(inventory('NAS', [targetFile])));
  context.after(() => rm(root, { recursive: true, force: true }));

  await execFileAsync(process.execPath,
    [cli, 'albums', inventoryPath, definitionsPath, manifestPath]);
  await execFileAsync(process.execPath,
    [cli, 'resolve-albums', manifestPath, targetPath, reportPath]);

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.deepEqual(manifest.counts, { albums: 1, memberships: 1, uniqueSourceFiles: 1 });
  assert.equal(report.summary.complete, true);
  assert.equal(report.summary.contentMatches, 1);
  assert.equal(report.albums[0].members[0].targetRelativePath, 'NAS/renamed.JPG');
});

test('inventory CLI converts a complete offline Adobe API snapshot to albums.json', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-adobe-album-cli-'));
  const inventoryPath = path.join(root, 'lightroom.json');
  const snapshotPath = path.join(root, 'adobe-snapshot.json');
  const definitionsPath = path.join(root, 'albums.json');
  const body = 'original';
  const digest = createHash('sha256').update(body).digest('hex');
  const sourceFile = { relativePath: '2026/10/photo.ARW', extension: 'ARW',
    bytes: body.length, sha256: digest };
  await writeFile(inventoryPath, JSON.stringify(inventory('Lightroom', [sourceFile])));
  await writeFile(snapshotPath, JSON.stringify({
    schema: 'https://lr-film.local/schema/adobe-lightroom-api-snapshot/v1',
    schemaVersion: 1,
    albums: { complete: true, pages: [{ resources: [
      { id: 'favorites', type: 'album', subtype: 'project', payload: { name: '精選' } },
    ], links: {} }] },
    albumAssets: { favorites: { complete: true, pages: [{ resources: [
      { id: 'membership', type: 'album_asset', asset: { id: 'asset', type: 'asset',
        subtype: 'image', payload: { importSource: {
          fileName: 'photo.ARW', fileSize: body.length, sha256: digest,
        } } } },
    ], links: {} }] } },
  }));
  context.after(() => rm(root, { recursive: true, force: true }));

  const { stdout } = await execFileAsync(process.execPath,
    [cli, 'adobe-albums', inventoryPath, snapshotPath, definitionsPath]);
  assert.match(stdout, /1 albums, 1 memberships/u);
  assert.deepEqual(JSON.parse(await readFile(definitionsPath, 'utf8')), {
    schemaVersion: 1,
    albums: [{ id: 'favorites', name: '精選', parentId: null,
      members: ['2026/10/photo.ARW'] }],
  });
});

test('Adobe snapshot CLI requires environment credentials and leaves no partial output', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-adobe-snapshot-cli-'));
  const output = path.join(root, 'adobe-snapshot.json');
  context.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(() => execFileAsync(process.execPath, [cli, 'adobe-snapshot', output], {
    env: { ...process.env, LR_FILM_ADOBE_API_KEY: '', LR_FILM_ADOBE_ACCESS_TOKEN: '' },
  }), /Adobe API key is required/u);
  await assert.rejects(() => readFile(output), (error) => error.code === 'ENOENT');
});
