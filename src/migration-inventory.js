import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { opendir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const MEDIA_EXTENSIONS = new Set([
  '.arw', '.dng', '.jpg', '.jpeg', '.mp4', '.heic', '.heif', '.tif', '.tiff',
]);

function portablePath(value) {
  return value.split(path.sep).join('/').normalize('NFC');
}

function positiveLimit(value) {
  const limit = Number(value ?? 1_000_000);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000_000) {
    throw new TypeError('maxFiles must be an integer between 1 and 10000000');
  }
  return limit;
}

function statFingerprint(fileStat) {
  return {
    dev: String(fileStat.dev), ino: String(fileStat.ino), bytes: Number(fileStat.size),
    mtimeNs: String(fileStat.mtimeNs), ctimeNs: String(fileStat.ctimeNs),
  };
}

function reusableDigest(cached, fingerprint) {
  return cached && cached.dev === fingerprint.dev && cached.ino === fingerprint.ino
    && cached.bytes === fingerprint.bytes && cached.mtimeNs === fingerprint.mtimeNs
    && cached.ctimeNs === fingerprint.ctimeNs && /^[a-f0-9]{64}$/u.test(cached.sha256);
}

async function stableFileDigest(filePath, cached = null) {
  const before = await stat(filePath, { bigint: true });
  if (!before.isFile()) throw new Error('Inventory target is not a regular file');
  const fingerprint = statFingerprint(before);
  if (reusableDigest(cached, fingerprint)) {
    return { bytes: fingerprint.bytes, sha256: cached.sha256, fingerprint, reused: true };
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  const after = await stat(filePath, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
    throw new Error(`File changed while hashing: ${filePath}`);
  }
  return { bytes: Number(before.size), sha256: hash.digest('hex'),
    fingerprint: statFingerprint(after), reused: false };
}

function validateLabel(value) {
  const label = String(value ?? '').trim();
  if (!label || label.length > 120) throw new TypeError('label must contain 1–120 characters');
  return label;
}

export async function buildMigrationInventory(rootPath, {
  label = path.basename(path.resolve(rootPath)), maxFiles, onProgress = null,
  cachedFiles = new Map(),
} = {}) {
  const root = await realpath(path.resolve(rootPath));
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) throw new TypeError('inventory root must be a directory');
  const limit = positiveLimit(maxFiles);
  const files = [];
  const skipped = { symbolicLinks: 0, unsupportedFiles: 0, nonFiles: 0 };
  const directories = [''];

  while (directories.length) {
    const relativeDirectory = directories.shift();
    const absoluteDirectory = path.join(root, relativeDirectory);
    const directory = await opendir(absoluteDirectory);
    const entries = [];
    for await (const entry of directory) entries.push(entry);
    entries.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
    for (const entry of entries) {
      const relative = path.join(relativeDirectory, entry.name);
      if (entry.isSymbolicLink()) { skipped.symbolicLinks += 1; continue; }
      if (entry.isDirectory()) { directories.push(relative); continue; }
      if (!entry.isFile()) { skipped.nonFiles += 1; continue; }
      const extension = path.extname(entry.name).toLowerCase();
      if (!MEDIA_EXTENSIONS.has(extension)) { skipped.unsupportedFiles += 1; continue; }
      if (files.length >= limit) throw new RangeError(`Inventory exceeds maxFiles (${limit})`);
      const relativePath = portablePath(relative);
      const digest = await stableFileDigest(path.join(root, relative), cachedFiles.get(relativePath));
      files.push({ relativePath, extension: extension.slice(1).toUpperCase(),
        bytes: digest.bytes, sha256: digest.sha256 });
      await onProgress?.({ files: files.length, relativePath, reused: digest.reused,
        checkpoint: { relativePath, ...digest.fingerprint, sha256: digest.sha256 } });
    }
  }

  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-Hant'));
  const byExtension = {};
  let totalBytes = 0;
  for (const file of files) {
    byExtension[file.extension] = (byExtension[file.extension] ?? 0) + 1;
    totalBytes += file.bytes;
  }
  return {
    schema: 'https://lr-film.local/schema/migration-inventory/v1', schemaVersion: 1,
    generatedAt: new Date().toISOString(), label: validateLabel(label),
    policy: { readOnly: true, hash: 'SHA-256', symbolicLinksFollowed: false },
    counts: { files: files.length, totalBytes, byExtension }, skipped, files,
  };
}

export function validateMigrationInventory(value) {
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.files)) {
    throw new TypeError('Unsupported migration inventory');
  }
  const paths = new Set();
  for (const file of value.files) {
    if (typeof file.relativePath !== 'string' || !file.relativePath
        || file.relativePath.startsWith('/') || file.relativePath.split('/').includes('..')) {
      throw new TypeError('Inventory contains an unsafe relative path');
    }
    if (paths.has(file.relativePath)) throw new TypeError('Inventory contains duplicate relative paths');
    paths.add(file.relativePath);
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/u.test(file.sha256)) {
      throw new TypeError('Inventory contains invalid size or SHA-256');
    }
  }
  return value;
}

function contentGroups(files) {
  const groups = new Map();
  for (const file of files) {
    const key = `${file.bytes}:${file.sha256}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file.relativePath);
  }
  return groups;
}

function unmatchedContent(expectedGroups, actualGroups) {
  const records = [];
  for (const [key, expectedPaths] of expectedGroups) {
    const actualCount = actualGroups.get(key)?.length ?? 0;
    const count = Math.max(0, expectedPaths.length - actualCount);
    if (!count) continue;
    const separator = key.indexOf(':');
    records.push({
      bytes: Number(key.slice(0, separator)), sha256: key.slice(separator + 1), count,
      examplePaths: expectedPaths.slice(actualCount, actualCount + Math.min(5, count)),
    });
  }
  return records.sort((left, right) => left.sha256.localeCompare(right.sha256));
}

export function compareMigrationInventories(expectedInput, actualInput) {
  const expected = validateMigrationInventory(expectedInput);
  const actual = validateMigrationInventory(actualInput);
  const expectedGroups = contentGroups(expected.files);
  const actualGroups = contentGroups(actual.files);
  const missing = unmatchedContent(expectedGroups, actualGroups);
  const extra = unmatchedContent(actualGroups, expectedGroups);
  const actualByPath = new Map(actual.files.map((file) => [file.relativePath, file]));
  const changedAtSamePath = expected.files.flatMap((file) => {
    const candidate = actualByPath.get(file.relativePath);
    if (!candidate || candidate.sha256 === file.sha256 && candidate.bytes === file.bytes) return [];
    return [{ relativePath: file.relativePath,
      expected: { bytes: file.bytes, sha256: file.sha256 },
      actual: { bytes: candidate.bytes, sha256: candidate.sha256 } }];
  });
  const duplicateContent = [...actualGroups.entries()].flatMap(([key, paths]) => {
    if (paths.length < 2) return [];
    const separator = key.indexOf(':');
    return [{ bytes: Number(key.slice(0, separator)), sha256: key.slice(separator + 1), count: paths.length,
      paths: paths.slice(0, 20) }];
  }).sort((left, right) => right.count - left.count || left.sha256.localeCompare(right.sha256));
  const missingFiles = missing.reduce((sum, item) => sum + item.count, 0);
  const extraFiles = extra.reduce((sum, item) => sum + item.count, 0);
  return {
    schema: 'https://lr-film.local/schema/migration-comparison/v1', schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    expected: { label: expected.label, files: expected.files.length, bytes: expected.counts?.totalBytes ?? null },
    actual: { label: actual.label, files: actual.files.length, bytes: actual.counts?.totalBytes ?? null },
    summary: {
      matchedFiles: expected.files.length - missingFiles,
      missingFiles, extraFiles, changedAtSamePath: changedAtSamePath.length,
      expectedContentCovered: missingFiles === 0,
      exactContentMatch: missingFiles === 0 && extraFiles === 0,
    },
    missing, extra, changedAtSamePath, duplicateContent,
  };
}

export { MEDIA_EXTENSIONS, stableFileDigest };
