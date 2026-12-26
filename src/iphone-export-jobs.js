import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_RECIPE } from './recipes.js';

// Bump when the colour / render maths changes without any recipe field
// changing (e.g. a calibration), so existing iPhone exports are redone.
export const IPHONE_RENDER_MATH_VERSION = 10;

function safeSegment(value, fallback) {
  return String(value ?? '').normalize('NFC').replace(/[\x00-\x1f/:]/gu, '-').trim() || fallback;
}

function safeFolder(value) {
  const folder = String(value ?? '');
  if (path.isAbsolute(folder) || folder.includes('\0') || folder.split(path.sep).includes('..')) {
    throw new TypeError('folder must be a safe relative path');
  }
  return folder;
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id, mediaId: row.media_id, mediaName: row.media_name, folder: row.folder,
    sourceFormat: row.source_format, sourceIdentity: row.source_identity,
    status: row.status, attempts: Number(row.attempts),
    recipe: row.recipe_json ? JSON.parse(row.recipe_json) : null,
    location: row.location_json ? JSON.parse(row.location_json) : null,
    contentKey: row.content_key, outputRelativePath: row.output_relative_path,
    manifestRelativePath: row.manifest_relative_path,
    sourceBytes: row.source_bytes === null ? null : Number(row.source_bytes),
    outputBytes: row.output_bytes === null ? null : Number(row.output_bytes),
    sourceSha256: row.source_sha256, outputSha256: row.output_sha256,
    engine: row.engine, command: row.command_json ? JSON.parse(row.command_json) : null,
    error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
    startedAt: row.started_at, finishedAt: row.finished_at,
    expiresAt: row.expires_at, cleanedAt: row.cleaned_at,
  };
}

export function iphoneContentKey({ mediaId, sourceIdentity, recipe = null, location = null, captureOffsetSeconds = 0 }) {
  // Every rendering field counts, so a white-balance, HSL, crop or tone change
  // makes a new export instead of reusing the old JPEG. Missing fields use
  // their defaults so partial and full recipes hash alike.
  const renderRecipe = recipe
    ? Object.fromEntries(Object.keys(DEFAULT_RECIPE).map((field) => [field, recipe[field] ?? DEFAULT_RECIPE[field]]))
    : null;
  const gps = location ? {
    latitude: Number(location.latitude), longitude: Number(location.longitude),
  } : null;
  return createHash('sha256').update(JSON.stringify({
    schemaVersion: 5, renderMath: IPHONE_RENDER_MATH_VERSION, mediaId, sourceIdentity,
    recipe: renderRecipe, location: gps,
    // Only a corrected clock joins the key, so existing exports stay reusable.
    ...(captureOffsetSeconds ? { captureOffsetSeconds } : {}),
    output: { format: 'JPEG', longEdge: 2560, quality: 85, colorSpace: 'sRGB',
      exifStructure: 'apple-compatible-v1' },
  })).digest('hex');
}

export function sourceIdentityFor(fileStat) {
  return `${fileStat.dev}:${fileStat.ino}:${fileStat.size}:${fileStat.mtimeNs}:${fileStat.ctimeNs}`;
}

// How a source file compares with the identity recorded earlier:
//   'same'        nothing differs;
//   'ctime-only'  only the status-change time differs. The NAS (SMB) was seen
//                 reporting a passing ctime for an untouched file (D-083), so
//                 this alone does not stop an export; content is still
//                 checked by SHA-256 around the render;
//   'changed'     a different file (device/inode), size or modification time.
export function compareSourceIdentity(identity, fileStat) {
  const [dev, ino, size, mtimeNs, ctimeNs] = String(identity ?? '').split(':');
  if ([dev, ino, size, mtimeNs].some((value) => value === undefined)) return 'changed';
  if (String(fileStat.dev) !== dev || String(fileStat.ino) !== ino
      || String(fileStat.size) !== size || String(fileStat.mtimeNs) !== mtimeNs) return 'changed';
  return String(fileStat.ctimeNs) === ctimeNs ? 'same' : 'ctime-only';
}

export class IphoneExportJobStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS iphone_export_jobs (
        id TEXT PRIMARY KEY, media_id TEXT NOT NULL, media_name TEXT NOT NULL,
        folder TEXT NOT NULL, source_format TEXT NOT NULL, source_identity TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'canceled', 'cleaned')),
        attempts INTEGER NOT NULL DEFAULT 0, recipe_json TEXT, location_json TEXT,
        content_key TEXT NOT NULL UNIQUE, output_relative_path TEXT NOT NULL UNIQUE,
        manifest_relative_path TEXT NOT NULL UNIQUE, source_bytes INTEGER, output_bytes INTEGER,
        source_sha256 TEXT, output_sha256 TEXT, engine TEXT, command_json TEXT, error TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
        expires_at TEXT, cleaned_at TEXT
      );
      CREATE INDEX IF NOT EXISTS iphone_export_jobs_status_created
        ON iphone_export_jobs(status, created_at);
      CREATE INDEX IF NOT EXISTS iphone_export_jobs_media_created
        ON iphone_export_jobs(media_id, created_at);
    `);
    this.db.prepare(`UPDATE iphone_export_jobs SET status = 'queued', updated_at = ?,
      started_at = NULL, error = '服務中斷後已安全重新排隊' WHERE status = 'running'`)
      .run(new Date().toISOString());
  }

  enqueue({ mediaId, mediaName, folder = '', sourceFormat, sourceIdentity, recipe = null, location = null, captureOffsetSeconds = 0 }) {
    if (!/^[A-Za-z0-9_-]{8,128}$/u.test(String(mediaId ?? ''))) throw new TypeError('invalid mediaId');
    const safeRelativeFolder = safeFolder(folder);
    const format = safeSegment(sourceFormat, 'PHOTO').toUpperCase();
    const identity = String(sourceIdentity ?? '').trim();
    if (!identity) throw new TypeError('sourceIdentity is required');
    const contentKey = iphoneContentKey({ mediaId, sourceIdentity: identity, recipe, location, captureOffsetSeconds });
    const existing = this.db.prepare('SELECT * FROM iphone_export_jobs WHERE content_key = ?').get(contentKey);
    if (existing) {
      if (['failed', 'canceled', 'cleaned'].includes(existing.status)) {
        const now = new Date().toISOString();
        this.db.prepare(`UPDATE iphone_export_jobs SET status = 'queued', error = NULL,
          updated_at = ?, started_at = NULL, finished_at = NULL, expires_at = NULL,
          cleaned_at = NULL WHERE id = ?`).run(now, existing.id);
      }
      return this.get(existing.id);
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    const original = safeSegment(mediaName, 'photo');
    const extension = path.extname(original);
    const stem = safeSegment(extension ? original.slice(0, -extension.length) : original, 'photo');
    const previousVersions = Number(this.db.prepare(
      'SELECT COUNT(*) AS count FROM iphone_export_jobs WHERE media_id = ?',
    ).get(mediaId).count);
    const version = previousVersions === 0 ? '' : `__v${previousVersions + 1}`;
    const outputName = `${stem}__${format}__iPhone${version}.jpg`;
    const relativeDirectory = path.join(safeRelativeFolder, '_輸出', 'iPhone', id);
    const outputRelativePath = path.join(relativeDirectory, outputName);
    const manifestRelativePath = path.join(relativeDirectory, `${outputName}.manifest.json`);
    this.db.prepare(`INSERT INTO iphone_export_jobs
      (id, media_id, media_name, folder, source_format, source_identity, status,
       recipe_json, location_json, content_key, output_relative_path,
       manifest_relative_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, mediaId, original, safeRelativeFolder, format, identity,
        recipe ? JSON.stringify(recipe) : null, location ? JSON.stringify(location) : null,
        contentKey, outputRelativePath, manifestRelativePath, now, now);
    return this.get(id);
  }

  get(id) { return mapJob(this.db.prepare('SELECT * FROM iphone_export_jobs WHERE id = ?').get(id)); }
  list(limit = 50) {
    const safe = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
    return this.db.prepare('SELECT * FROM iphone_export_jobs ORDER BY created_at DESC LIMIT ?').all(safe).map(mapJob);
  }
  claimNext() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare("SELECT id FROM iphone_export_jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1").get();
      if (!row) { this.db.exec('COMMIT'); return null; }
      const now = new Date().toISOString();
      this.db.prepare("UPDATE iphone_export_jobs SET status = 'running', attempts = attempts + 1, started_at = ?, updated_at = ?, error = NULL WHERE id = ? AND status = 'queued'")
        .run(now, now, row.id);
      this.db.exec('COMMIT');
      return this.get(row.id);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  complete(id, details) {
    const job = this.get(id);
    if (!job || job.status !== 'running') throw new Error('iPhone export job is not running');
    const now = new Date().toISOString();
    const expiresAt = new Date(new Date(job.startedAt).getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare(`UPDATE iphone_export_jobs SET status = 'completed', source_bytes = ?, output_bytes = ?,
      source_sha256 = ?, output_sha256 = ?, engine = ?, command_json = ?, error = NULL,
      updated_at = ?, finished_at = ?, expires_at = ? WHERE id = ? AND status = 'running'`)
      .run(details.sourceBytes, details.outputBytes, details.sourceSha256, details.outputSha256,
        details.engine, JSON.stringify(details.command), now, now, expiresAt, id);
    return this.get(id);
  }
  fail(id, error) {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE iphone_export_jobs SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status = 'running'")
      .run(error instanceof Error ? error.message : String(error), now, now, id);
    return this.get(id);
  }
  retry(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare("UPDATE iphone_export_jobs SET status = 'queued', error = NULL, updated_at = ?, started_at = NULL, finished_at = NULL, expires_at = NULL, cleaned_at = NULL WHERE id = ? AND status IN ('failed', 'canceled', 'cleaned')")
      .run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only failed, canceled, or cleaned jobs can be retried');
    return this.get(id);
  }
  cancel(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare("UPDATE iphone_export_jobs SET status = 'canceled', updated_at = ?, finished_at = ? WHERE id = ? AND status = 'queued'").run(now, now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only queued jobs can be canceled');
    return this.get(id);
  }
  expired(now = new Date()) {
    return this.db.prepare("SELECT * FROM iphone_export_jobs WHERE status = 'completed' AND expires_at <= ? ORDER BY expires_at").all(now.toISOString()).map(mapJob);
  }
  markCleaned(id, now = new Date()) {
    const at = now.toISOString();
    const result = this.db.prepare("UPDATE iphone_export_jobs SET status = 'cleaned', cleaned_at = ?, updated_at = ? WHERE id = ? AND status = 'completed'").run(at, at, id);
    if (Number(result.changes) !== 1) throw new Error('Completed iPhone export was not available to clean');
    return this.get(id);
  }
  close() { this.db.close(); }
}
