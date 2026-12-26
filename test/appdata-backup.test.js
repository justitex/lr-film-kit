import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  appDataBackupDue, appDataBackupHealth, createAppDataBackup, pruneScheduledAppDataBackups, restoreAppDataBackup,
  runScheduledAppDataBackup, runScheduledFileBackup, verifyAppDataBackup,
} from '../src/appdata-backup.js';

async function makeRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-appdata-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createDatabase(filePath, values = ['first']) {
  const database = new DatabaseSync(filePath);
  database.exec('PRAGMA journal_mode = WAL; CREATE TABLE records (value TEXT NOT NULL);');
  const insert = database.prepare('INSERT INTO records VALUES (?)');
  for (const value of values) insert.run(value);
  return database;
}

test('creates a live WAL-safe AppData backup and verifies its manifest', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  const backupRoot = path.join(root, 'backups', 'appdata-20261017');
  await mkdir(dataRoot);
  const live = createDatabase(path.join(dataRoot, 'recipes.sqlite'), ['first', 'committed-in-wal']);
  t.after(() => live.close());

  const result = await createAppDataBackup(dataRoot, backupRoot, {
    now: new Date('2026-10-17T12:00:00.000Z'),
  });
  assert.equal(result.manifest.files.length, 1);
  assert.equal(result.manifest.files[0].name, 'recipes.sqlite');
  assert.equal(result.manifest.createdAt, '2026-10-17T12:00:00.000Z');
  assert.equal(JSON.stringify(result.manifest).includes(dataRoot), false);

  const verified = await verifyAppDataBackup(backupRoot);
  assert.equal(verified.verified, true);
  const copy = new DatabaseSync(path.join(backupRoot, 'recipes.sqlite'), { readOnly: true });
  assert.deepEqual(copy.prepare('SELECT value FROM records ORDER BY rowid').all().map((row) => row.value), [
    'first', 'committed-in-wal',
  ]);
  copy.close();
});

test('detects corruption and refuses to overwrite backup targets', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  const backupRoot = path.join(root, 'backup');
  await mkdir(dataRoot);
  createDatabase(path.join(dataRoot, 'catalog.sqlite')).close();
  await createAppDataBackup(dataRoot, backupRoot);

  await assert.rejects(() => createAppDataBackup(dataRoot, backupRoot), /Target already exists/u);
  await appendFile(path.join(backupRoot, 'catalog.sqlite'), 'changed');
  await assert.rejects(() => verifyAppDataBackup(backupRoot), /byte count does not match/u);
});

test('restores only into a new isolated target and keeps database contents', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  const backupRoot = path.join(root, 'backup');
  const restoreRoot = path.join(root, 'isolated-restore');
  await mkdir(dataRoot);
  createDatabase(path.join(dataRoot, 'markers.sqlite'), ['pick', 'five-stars']).close();
  await createAppDataBackup(dataRoot, backupRoot);

  const restored = await restoreAppDataBackup(backupRoot, restoreRoot);
  assert.equal(restored.verified, true);
  const database = new DatabaseSync(path.join(restoreRoot, 'markers.sqlite'), { readOnly: true });
  assert.deepEqual(database.prepare('SELECT value FROM records ORDER BY rowid').all().map((row) => row.value), [
    'pick', 'five-stars',
  ]);
  database.close();
  await assert.rejects(() => restoreAppDataBackup(backupRoot, restoreRoot), /Target already exists/u);
  await assert.rejects(
    () => restoreAppDataBackup(backupRoot, path.join(backupRoot, 'nested')),
    /outside the backup directory/u,
  );
});

test('rejects backups inside AppData and unknown files in a backup', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  const backupRoot = path.join(root, 'backup');
  await mkdir(dataRoot);
  createDatabase(path.join(dataRoot, 'jobs.sqlite')).close();

  await assert.rejects(
    () => createAppDataBackup(dataRoot, path.join(dataRoot, 'backup')),
    /outside LR_FILM_DATA_ROOT/u,
  );
  await createAppDataBackup(dataRoot, backupRoot);
  await writeFile(path.join(backupRoot, 'unexpected.txt'), 'not in manifest');
  await assert.rejects(() => verifyAppDataBackup(backupRoot), /Unexpected backup entry/u);
});

test('scheduled backups persist healthy and failed status without losing the last success', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  const backupRoot = path.join(root, 'external');
  await mkdir(dataRoot);
  createDatabase(path.join(dataRoot, 'locations.sqlite')).close();
  const createdAt = new Date('2026-10-17T03:15:00.000Z');

  await runScheduledAppDataBackup(dataRoot, backupRoot, { now: createdAt });
  const healthy = await appDataBackupHealth(dataRoot, {
    configured: true, now: new Date('2026-10-17T04:15:00.000Z'),
  });
  assert.deepEqual(
    { state: healthy.state, databaseCount: healthy.databaseCount, ageHours: healthy.ageHours },
    { state: 'healthy', databaseCount: 1, ageHours: 1 },
  );

  await assert.rejects(
    () => runScheduledAppDataBackup(dataRoot, backupRoot, { now: createdAt }),
    /Target already exists/u,
  );
  const failed = await appDataBackupHealth(dataRoot, {
    configured: true, now: new Date('2026-10-17T05:15:00.000Z'),
  });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.lastSuccessAt, createdAt.toISOString());
  assert.match(failed.error, /Target already exists/u);
  assert.equal((await appDataBackupHealth(dataRoot)).state, 'not-configured');
});

test('scheduled backups keep 30 days and leave unrelated entries alone', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  const backupRoot = path.join(root, 'external');
  await mkdir(dataRoot);
  createDatabase(path.join(dataRoot, 'locations.sqlite')).close();
  const keptNames = [
    'appdata-20260924T031500Z',
    'appdata-20261001T031500.123Z',
    '.appdata-20260101T031500Z.partial-abc',
    'appdata-manual',
  ];
  for (const name of ['appdata-20260901T031500Z', 'appdata-20260923T031459.999Z', ...keptNames]) {
    await mkdir(path.join(backupRoot, name), { recursive: true });
  }
  await writeFile(path.join(backupRoot, 'appdata-20250101T000000Z'), 'not a directory');

  const result = await runScheduledAppDataBackup(dataRoot, backupRoot, {
    now: new Date('2026-10-23T03:15:00.000Z'),
  });
  assert.deepEqual(result.pruned, ['appdata-20260901T031500Z', 'appdata-20260923T031459.999Z']);
  assert.deepEqual(
    await pruneScheduledAppDataBackups(backupRoot, { now: new Date('2026-10-23T03:15:00.000Z') }),
    [],
  );
});

test('scheduled file backups copy settings and folders and prune only old file backups', async (t) => {
  const root = await makeRoot(t);
  const backupRoot = path.join(root, 'external');
  const settings = path.join(root, '.lr-film-private.env');
  const history = path.join(root, 'claude-history');
  await writeFile(settings, "LR_FILM_PORT=4173\n");
  await mkdir(path.join(history, 'memory'), { recursive: true });
  await writeFile(path.join(history, 'memory', 'notes.md'), 'remember');
  for (const name of ['files-20260901T031500Z', 'appdata-20260901T031500Z', 'files-20261001T031500Z']) {
    await mkdir(path.join(backupRoot, name), { recursive: true });
  }

  const result = await runScheduledFileBackup([settings, history, path.join(root, 'absent')], backupRoot, {
    now: new Date('2026-10-23T03:15:00.000Z'),
  });
  assert.equal(path.basename(result.backupRoot), 'files-20261023T031500Z');
  assert.deepEqual(result.copied, ['.lr-film-private.env', 'claude-history']);
  assert.deepEqual(result.missing, [path.join(root, 'absent')]);
  assert.deepEqual(result.pruned, ['files-20260901T031500Z']);
  assert.equal(await readFile(path.join(result.backupRoot, 'claude-history', 'memory', 'notes.md'), 'utf8'), 'remember');
  assert.deepEqual(
    (await readdir(backupRoot)).sort(),
    ['appdata-20260901T031500Z', 'files-20261001T031500Z', 'files-20261023T031500Z'],
  );
  await assert.rejects(() => runScheduledFileBackup([path.join(root, 'absent')], backupRoot), /None of the files/u);
});

test('catch-up is due without a success or once the last success is old enough', async (t) => {
  const root = await makeRoot(t);
  const dataRoot = path.join(root, 'data');
  await mkdir(dataRoot);
  assert.equal(await appDataBackupDue(dataRoot), true, 'never backed up');
  const success = new Date('2026-11-14T03:15:00+08:00');
  await writeFile(path.join(dataRoot, 'appdata-backup-status.json'), JSON.stringify({
    schemaVersion: 1, lastAttemptAt: success.toISOString(), lastSuccessAt: success.toISOString(), error: null,
  }));
  const hours = (value) => new Date(success.getTime() + value * 3600 * 1000);
  assert.equal(await appDataBackupDue(dataRoot, { now: hours(25.9), minAgeHours: 26 }), false);
  assert.equal(await appDataBackupDue(dataRoot, { now: hours(26), minAgeHours: 26 }), true);
});
