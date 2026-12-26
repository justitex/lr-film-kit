import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function safeSegment(value) {
  return String(value).normalize('NFC').replace(/[\x00-\x1f/:]/g, '-').trim() || 'folder';
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    folder: row.folder,
    status: row.status,
    attempts: Number(row.attempts),
    assetCount: Number(row.asset_count ?? 0),
    estimatedSourceBytes: Number(row.estimated_source_bytes ?? 0),
    copiedBytes: Number(row.copied_bytes ?? 0),
    fileCount: Number(row.file_count ?? 0),
    outputName: row.output_name,
    outputBytes: row.output_bytes === null ? null : Number(row.output_bytes),
    sha256: row.sha256,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export class PortabilityJobStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS portability_jobs (
        id TEXT PRIMARY KEY,
        folder TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'canceled')),
        attempts INTEGER NOT NULL DEFAULT 0,
        asset_count INTEGER NOT NULL DEFAULT 0,
        estimated_source_bytes INTEGER NOT NULL DEFAULT 0,
        copied_bytes INTEGER NOT NULL DEFAULT 0,
        file_count INTEGER NOT NULL DEFAULT 0,
        output_name TEXT NOT NULL UNIQUE,
        output_bytes INTEGER,
        sha256 TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS portability_jobs_status_created
        ON portability_jobs(status, created_at);
    `);
    this.db.prepare(`
      UPDATE portability_jobs
      SET status = 'queued', updated_at = ?, started_at = NULL,
          error = '服務中斷後已安全重新排隊'
      WHERE status = 'running'
    `).run(new Date().toISOString());
  }

  enqueue({ folder, includeSourceFiles }) {
    const selectedFolder = String(folder ?? '').trim();
    if (!selectedFolder || path.isAbsolute(selectedFolder) || selectedFolder.includes('\0')) {
      throw new TypeError('folder must be a non-empty relative catalog folder');
    }
    if (includeSourceFiles !== true) throw new TypeError('includeSourceFiles must be explicitly true');
    const id = randomUUID();
    const now = new Date().toISOString();
    const outputName = `lr-film-${safeSegment(path.basename(selectedFolder))}-${id.slice(0, 8)}.zip`;
    this.db.prepare(`
      INSERT INTO portability_jobs
        (id, folder, status, output_name, created_at, updated_at)
      VALUES (?, ?, 'queued', ?, ?, ?)
    `).run(id, selectedFolder, outputName, now, now);
    return this.get(id);
  }

  get(id) {
    return mapJob(this.db.prepare('SELECT * FROM portability_jobs WHERE id = ?').get(id));
  }

  list(limit = 20) {
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    return this.db.prepare('SELECT * FROM portability_jobs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit).map(mapJob);
  }

  claimNext() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(`
        SELECT id FROM portability_jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1
      `).get();
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE portability_jobs
        SET status = 'running', attempts = attempts + 1, started_at = ?, updated_at = ?, error = NULL
        WHERE id = ? AND status = 'queued'
      `).run(now, now, row.id);
      this.db.exec('COMMIT');
      return this.get(row.id);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  setEstimate(id, { assetCount, estimatedSourceBytes }) {
    this.db.prepare(`
      UPDATE portability_jobs
      SET asset_count = ?, estimated_source_bytes = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(assetCount, estimatedSourceBytes, new Date().toISOString(), id);
    return this.get(id);
  }

  setProgress(id, { copiedBytes, fileCount }) {
    this.db.prepare(`
      UPDATE portability_jobs
      SET copied_bytes = ?, file_count = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(copiedBytes, fileCount, new Date().toISOString(), id);
  }

  complete(id, { outputBytes, sha256, assetCount, sourceBytes, fileCount }) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE portability_jobs
      SET status = 'completed', output_bytes = ?, sha256 = ?, asset_count = ?,
          estimated_source_bytes = ?, copied_bytes = ?, file_count = ?, error = NULL,
          updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'running'
    `).run(outputBytes, sha256, assetCount, sourceBytes, sourceBytes, fileCount, now, now, id);
    if (Number(result.changes) !== 1) throw new Error('Portability job is not running');
    return this.get(id);
  }

  fail(id, error) {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE portability_jobs SET status = 'failed', error = ?, updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'running'
    `).run(error instanceof Error ? error.message : String(error), now, now, id);
    return this.get(id);
  }

  retry(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE portability_jobs
      SET status = 'queued', copied_bytes = 0, file_count = 0, error = NULL,
          updated_at = ?, started_at = NULL, finished_at = NULL
      WHERE id = ? AND status = 'failed'
    `).run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only failed portability jobs can be retried');
    return this.get(id);
  }

  cancel(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE portability_jobs SET status = 'canceled', updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'queued'
    `).run(now, now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only queued portability jobs can be canceled');
    return this.get(id);
  }

  close() {
    this.db.close();
  }
}
