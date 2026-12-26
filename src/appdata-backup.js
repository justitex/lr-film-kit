import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod, copyFile, cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const APPDATA_DATABASES = Object.freeze([
  'catalog.sqlite',
  'recipes.sqlite',
  'markers.sqlite',
  'navigation.sqlite',
  'locations.sqlite',
  'jobs.sqlite',
  'iphone-export-jobs.sqlite',
  'portability-jobs.sqlite',
  'video-export-jobs.sqlite',
  'similarity-jobs.sqlite',
  'styles.sqlite',
  'time-corrections.sqlite',
  'memory-layouts.sqlite',
]);

const MANIFEST_NAME = 'backup-manifest.json';
const STATUS_NAME = 'appdata-backup-status.json';
const DEFAULT_MAX_AGE_MS = 36 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 30;
const SCHEDULED_STAMP = String.raw`(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\.\d{3})?Z`;

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

async function ensureMissing(target) {
  try {
    await lstat(target);
    throw new Error(`Target already exists: ${target}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function prospectiveRealPath(input) {
  const resolved = path.resolve(input);
  const suffix = [];
  let current = resolved;
  while (true) {
    try {
      const base = await realpath(current);
      return path.join(base, ...suffix.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

async function sha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function readStatusFile(dataRoot) {
  try {
    const filePath = path.join(dataRoot, STATUS_NAME);
    await regularFile(filePath, 'AppData backup status');
    const status = JSON.parse(await readFile(filePath, 'utf8'));
    return status?.schemaVersion === 1 ? status : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { schemaVersion: 1, error: `Unreadable backup status: ${error.message}` };
  }
}

async function writeStatusFile(dataRoot, status) {
  const temporary = path.join(dataRoot, `.${STATUS_NAME}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(status, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path.join(dataRoot, STATUS_NAME));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function pragmaOk(database, pragma, fileName) {
  const rows = database.prepare(`PRAGMA ${pragma}`).all();
  const values = rows.flatMap((row) => Object.values(row));
  if (values.length !== 1 || values[0] !== 'ok') {
    throw new Error(`${fileName} failed SQLite ${pragma}: ${values.join(', ') || 'no result'}`);
  }
}

function inspectDatabase(filePath, fileName) {
  const database = new DatabaseSync(filePath, { readOnly: true });
  try {
    pragmaOk(database, 'quick_check', fileName);
    return {
      userVersion: Number(database.prepare('PRAGMA user_version').get().user_version ?? 0),
      pageCount: Number(database.prepare('PRAGMA page_count').get().page_count ?? 0),
    };
  } finally {
    database.close();
  }
}

async function regularFile(filePath, label) {
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${label} must be a regular file`);
  return info;
}

function validateManifest(manifest) {
  if (manifest?.schema !== 'https://lr-film.local/schema/appdata-backup/v1' || manifest.schemaVersion !== 1) {
    throw new Error('Unsupported AppData backup manifest');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('AppData backup manifest contains no databases');
  }
  const allowed = new Set(APPDATA_DATABASES);
  const names = new Set();
  for (const file of manifest.files) {
    if (!allowed.has(file?.name) || path.basename(file.name) !== file.name || names.has(file.name)) {
      throw new Error(`Unsafe or duplicate database entry: ${file?.name ?? ''}`);
    }
    if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0 || !/^[a-f0-9]{64}$/u.test(file.sha256)) {
      throw new Error(`Invalid database identity: ${file.name}`);
    }
    names.add(file.name);
  }
  return names;
}

export async function verifyAppDataBackup(backupRootInput) {
  const backupRoot = await realpath(path.resolve(backupRootInput));
  await regularFile(path.join(backupRoot, MANIFEST_NAME), 'Backup manifest');
  const manifest = JSON.parse(await readFile(path.join(backupRoot, MANIFEST_NAME), 'utf8'));
  const names = validateManifest(manifest);
  const expectedEntries = new Set([MANIFEST_NAME, ...names]);
  const entries = await readdir(backupRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!expectedEntries.has(entry.name) || !entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`Unexpected backup entry: ${entry.name}`);
    }
  }
  if (entries.length !== expectedEntries.size) throw new Error('Backup is missing a manifest entry');

  for (const file of manifest.files) {
    const filePath = path.join(backupRoot, file.name);
    const info = await regularFile(filePath, file.name);
    if (info.size !== file.bytes) throw new Error(`${file.name} byte count does not match its manifest`);
    if (await sha256(filePath) !== file.sha256) throw new Error(`${file.name} SHA-256 does not match its manifest`);
    inspectDatabase(filePath, file.name);
  }
  return { backupRoot, manifest, verified: true };
}

export async function createAppDataBackup(dataRootInput, targetInput, { now = new Date() } = {}) {
  const dataRoot = await realpath(path.resolve(dataRootInput));
  const target = await prospectiveRealPath(targetInput);
  if (target === dataRoot || isInside(dataRoot, target)) {
    throw new Error('Backup target must be outside LR_FILM_DATA_ROOT');
  }
  await ensureMissing(target);
  await mkdir(path.dirname(target), { recursive: true });
  const staging = path.join(path.dirname(target), `.${path.basename(target)}.partial-${randomUUID()}`);
  await mkdir(staging, { mode: 0o700 });

  try {
    const files = [];
    const missing = [];
    for (const name of APPDATA_DATABASES) {
      const source = path.join(dataRoot, name);
      try {
        await regularFile(source, name);
      } catch (error) {
        if (error.code === 'ENOENT') {
          missing.push(name);
          continue;
        }
        throw error;
      }

      const destination = path.join(staging, name);
      const sourceDatabase = new DatabaseSync(source, { readOnly: true });
      try {
        pragmaOk(sourceDatabase, 'quick_check', name);
        sourceDatabase.prepare('VACUUM INTO ?').run(destination);
      } finally {
        sourceDatabase.close();
      }
      await chmod(destination, 0o600);
      const database = inspectDatabase(destination, name);
      const info = await stat(destination);
      files.push({ name, bytes: info.size, sha256: await sha256(destination), ...database });
    }
    if (files.length === 0) throw new Error('LR_FILM_DATA_ROOT contains no recognized SQLite databases');

    const manifest = {
      schema: 'https://lr-film.local/schema/appdata-backup/v1',
      schemaVersion: 1,
      createdAt: now.toISOString(),
      sourceLabel: path.basename(dataRoot),
      consistency: 'sqlite-vacuum-into-per-database',
      files,
      missing,
    };
    await writeFile(path.join(staging, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx', mode: 0o600,
    });
    await verifyAppDataBackup(staging);
    await rename(staging, target);
    return { backupRoot: target, manifest, verified: true };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function restoreAppDataBackup(backupRootInput, targetInput) {
  const verified = await verifyAppDataBackup(backupRootInput);
  const target = await prospectiveRealPath(targetInput);
  if (target === verified.backupRoot || isInside(verified.backupRoot, target)) {
    throw new Error('Restore target must be outside the backup directory');
  }
  await ensureMissing(target);
  await mkdir(path.dirname(target), { recursive: true });
  const staging = path.join(path.dirname(target), `.${path.basename(target)}.partial-${randomUUID()}`);
  await mkdir(staging, { mode: 0o700 });

  try {
    for (const file of verified.manifest.files) {
      const destination = path.join(staging, file.name);
      await copyFile(path.join(verified.backupRoot, file.name), destination);
      await chmod(destination, 0o600);
      const info = await stat(destination);
      if (info.size !== file.bytes || await sha256(destination) !== file.sha256) {
        throw new Error(`${file.name} changed while restoring`);
      }
      inspectDatabase(destination, file.name);
    }
    await copyFile(path.join(verified.backupRoot, MANIFEST_NAME), path.join(staging, MANIFEST_NAME));
    await chmod(path.join(staging, MANIFEST_NAME), 0o600);
    await rename(staging, target);
    return { target, manifest: verified.manifest, verified: true };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

function scheduledStamp(now) {
  return now.toISOString().replaceAll(/[-:]/gu, '').replace('.000', '');
}

function scheduledBackupTime(name, prefix) {
  const match = new RegExp(`^${prefix}-${SCHEDULED_STAMP}$`, 'u').exec(name);
  if (!match) return Number.NaN;
  const [, year, month, day, hour, minute, second, fraction = ''] = match;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${fraction}Z`);
}

// Only removes complete scheduled backups (<prefix>-<timestamp>) older than the retention window;
// manual backups, partial staging directories and anything else in the backup root are left alone.
export async function pruneScheduledAppDataBackups(backupRootInput, {
  now = new Date(), retentionDays = DEFAULT_RETENTION_DAYS, keep = null, prefix = 'appdata',
} = {}) {
  const backupRoot = path.resolve(backupRootInput);
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  const removed = [];
  for (const entry of await readdir(backupRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keep) continue;
    const createdAt = scheduledBackupTime(entry.name, prefix);
    if (!Number.isFinite(createdAt) || createdAt >= cutoff) continue;
    await rm(path.join(backupRoot, entry.name), { recursive: true });
    removed.push(entry.name);
  }
  return removed.sort();
}

export async function runScheduledAppDataBackup(dataRootInput, backupRootInput, { now = new Date() } = {}) {
  const dataRoot = await realpath(path.resolve(dataRootInput));
  const backupRoot = await prospectiveRealPath(backupRootInput);
  await mkdir(backupRoot, { recursive: true });
  const previous = await readStatusFile(dataRoot);
  const target = path.join(backupRoot, `appdata-${scheduledStamp(now)}`);
  try {
    const result = await createAppDataBackup(dataRoot, target, { now });
    result.pruned = await pruneScheduledAppDataBackups(backupRoot, { now, keep: path.basename(target) });
    await writeStatusFile(dataRoot, {
      schemaVersion: 1,
      lastAttemptAt: now.toISOString(),
      lastSuccessAt: now.toISOString(),
      lastBackupName: path.basename(result.backupRoot),
      databaseCount: result.manifest.files.length,
      error: null,
    });
    return result;
  } catch (error) {
    await writeStatusFile(dataRoot, {
      schemaVersion: 1,
      lastAttemptAt: now.toISOString(),
      lastSuccessAt: previous?.lastSuccessAt ?? null,
      lastBackupName: previous?.lastBackupName ?? null,
      databaseCount: previous?.databaseCount ?? null,
      error: String(error.message ?? error).slice(0, 500),
    });
    throw error;
  }
}

// Plain copies of non-database files that live outside LR_FILM_DATA_ROOT (private settings,
// Claude session history), kept next to the AppData backups under the same retention.
export async function runScheduledFileBackup(sourceInputs, backupRootInput, { now = new Date() } = {}) {
  const backupRoot = await prospectiveRealPath(backupRootInput);
  await mkdir(backupRoot, { recursive: true });
  const target = path.join(backupRoot, `files-${scheduledStamp(now)}`);
  await ensureMissing(target);
  const staging = path.join(backupRoot, `.${path.basename(target)}.partial-${randomUUID()}`);
  await mkdir(staging, { mode: 0o700 });
  try {
    const copied = [];
    const missing = [];
    for (const input of sourceInputs) {
      const source = path.resolve(input);
      const destination = path.join(staging, path.basename(source));
      try {
        await cp(source, destination, { recursive: true, errorOnExist: true, force: false });
        copied.push(path.basename(source));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        missing.push(source);
      }
    }
    if (copied.length === 0) throw new Error('None of the files to back up exist');
    await rename(staging, target);
    const pruned = await pruneScheduledAppDataBackups(backupRoot, {
      now, keep: path.basename(target), prefix: 'files',
    });
    return { backupRoot: target, copied, missing, pruned };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

// Catch-up check for missed nightly runs (e.g. the Mac rebooted and nobody was
// logged in at 03:15): due when there is no success yet or the last one is at
// least `minAgeHours` old. A failed last attempt does not make it due sooner.
export async function appDataBackupDue(dataRootInput, { now = new Date(), minAgeHours = 26 } = {}) {
  const status = await readStatusFile(path.resolve(dataRootInput));
  const lastSuccess = status?.lastSuccessAt ? Date.parse(status.lastSuccessAt) : Number.NaN;
  if (!Number.isFinite(lastSuccess)) return true;
  return now.getTime() - lastSuccess >= minAgeHours * 60 * 60 * 1000;
}

export async function appDataBackupHealth(dataRootInput, {
  configured = false, now = new Date(), maxAgeMs = DEFAULT_MAX_AGE_MS,
} = {}) {
  const dataRoot = path.resolve(dataRootInput);
  const status = await readStatusFile(dataRoot);
  const lastSuccess = status?.lastSuccessAt ? Date.parse(status.lastSuccessAt) : Number.NaN;
  const ageMs = Number.isFinite(lastSuccess) ? Math.max(0, now.getTime() - lastSuccess) : null;
  let state = 'not-configured';
  if (configured && status?.error) state = 'failed';
  else if (configured && ageMs === null) state = 'never';
  else if (configured && ageMs > maxAgeMs) state = 'stale';
  else if (configured) state = 'healthy';
  return {
    configured,
    state,
    lastAttemptAt: status?.lastAttemptAt ?? null,
    lastSuccessAt: status?.lastSuccessAt ?? null,
    lastBackupName: status?.lastBackupName ?? null,
    databaseCount: Number.isSafeInteger(status?.databaseCount) ? status.databaseCount : null,
    ageHours: ageMs === null ? null : Math.round(ageMs / 36_000) / 100,
    maximumAgeHours: Math.round(maxAgeMs / 36_000) / 100,
    error: status?.error ?? null,
  };
}
