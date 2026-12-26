import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MODES = new Set(['original', 'mobile']);

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id, mediaId: row.media_id, mediaName: row.media_name, folder: row.folder,
    mode: row.mode, status: row.status, attempts: Number(row.attempts),
    outputRelativePath: row.output_relative_path, manifestRelativePath: row.manifest_relative_path,
    sourceBytes: row.source_bytes === null ? null : Number(row.source_bytes),
    outputBytes: row.output_bytes === null ? null : Number(row.output_bytes),
    sourceSha256: row.source_sha256, outputSha256: row.output_sha256,
    engine: row.engine, command: row.command_json ? JSON.parse(row.command_json) : null,
    error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
    startedAt: row.started_at, finishedAt: row.finished_at, expiresAt: row.expires_at,
    cleanedAt: row.cleaned_at,
  };
}

function safeName(value) {
  return String(value).normalize('NFC').replace(/[\x00-\x1f/:]/gu, '-').trim() || 'video.MP4';
}

export class VideoExportJobStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS video_export_jobs (
        id TEXT PRIMARY KEY, media_id TEXT NOT NULL, media_name TEXT NOT NULL, folder TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('original', 'mobile')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'canceled', 'cleaned')),
        attempts INTEGER NOT NULL DEFAULT 0, output_relative_path TEXT NOT NULL UNIQUE,
        manifest_relative_path TEXT NOT NULL UNIQUE, source_bytes INTEGER, output_bytes INTEGER,
        source_sha256 TEXT, output_sha256 TEXT, engine TEXT, command_json TEXT, error TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
        expires_at TEXT, cleaned_at TEXT
      );
      CREATE INDEX IF NOT EXISTS video_export_jobs_status_created
        ON video_export_jobs(status, created_at);
    `);
    this.db.prepare(`UPDATE video_export_jobs SET status = 'queued', updated_at = ?,
      started_at = NULL, error = '服務中斷後已安全重新排隊' WHERE status = 'running'`)
      .run(new Date().toISOString());
  }

  enqueue({ mediaId, mediaName, folder = '', mode }) {
    if (!MODES.has(mode)) throw new TypeError('mode must be original or mobile');
    if (!/^[A-Za-z0-9_-]{8,128}$/u.test(String(mediaId ?? ''))) throw new TypeError('invalid mediaId');
    const selectedFolder = String(folder ?? '');
    if (path.isAbsolute(selectedFolder) || selectedFolder.includes('\0') || selectedFolder.split(path.sep).includes('..')) {
      throw new TypeError('folder must be a safe relative path');
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const original = safeName(mediaName);
    const extension = path.extname(original) || '.MP4';
    const stem = original.slice(0, -extension.length) || 'video';
    const purpose = mode === 'mobile' ? '1080p' : 'original';
    const outputName = `${stem}__MP4__${purpose}__${id.slice(0, 8)}${extension.toLowerCase()}`;
    const relativeDirectory = path.join(selectedFolder, '_輸出', mode === 'mobile' ? '手機' : '原始', id);
    const outputRelativePath = path.join(relativeDirectory, outputName);
    const manifestRelativePath = path.join(relativeDirectory, 'manifest.json');
    this.db.prepare(`INSERT INTO video_export_jobs
      (id, media_id, media_name, folder, mode, status, output_relative_path,
       manifest_relative_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`)
      .run(id, mediaId, original, selectedFolder, mode, outputRelativePath, manifestRelativePath, now, now);
    return this.get(id);
  }

  get(id) { return mapJob(this.db.prepare('SELECT * FROM video_export_jobs WHERE id = ?').get(id)); }
  list(limit = 50) {
    const safe = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
    return this.db.prepare('SELECT * FROM video_export_jobs ORDER BY created_at DESC LIMIT ?').all(safe).map(mapJob);
  }
  claimNext() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare("SELECT id FROM video_export_jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1").get();
      if (!row) { this.db.exec('COMMIT'); return null; }
      const now = new Date().toISOString();
      this.db.prepare("UPDATE video_export_jobs SET status = 'running', attempts = attempts + 1, started_at = ?, updated_at = ?, error = NULL WHERE id = ? AND status = 'queued'")
        .run(now, now, row.id);
      this.db.exec('COMMIT');
      return this.get(row.id);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  complete(id, details) {
    const job = this.get(id);
    if (!job || job.status !== 'running') throw new Error('Video export job is not running');
    const now = new Date().toISOString();
    const expiresAt = new Date(new Date(job.startedAt).getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare(`UPDATE video_export_jobs SET status = 'completed', source_bytes = ?, output_bytes = ?,
      source_sha256 = ?, output_sha256 = ?, engine = ?, command_json = ?, error = NULL,
      updated_at = ?, finished_at = ?, expires_at = ? WHERE id = ? AND status = 'running'`)
      .run(details.sourceBytes, details.outputBytes, details.sourceSha256, details.outputSha256,
        details.engine, JSON.stringify(details.command), now, now, expiresAt, id);
    return this.get(id);
  }
  fail(id, error) {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE video_export_jobs SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status = 'running'")
      .run(error instanceof Error ? error.message : String(error), now, now, id);
    return this.get(id);
  }
  retry(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare("UPDATE video_export_jobs SET status = 'queued', error = NULL, updated_at = ?, started_at = NULL, finished_at = NULL, expires_at = NULL WHERE id = ? AND status IN ('failed', 'cleaned')")
      .run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only failed or cleaned jobs can be retried');
    return this.get(id);
  }
  cancel(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare("UPDATE video_export_jobs SET status = 'canceled', updated_at = ?, finished_at = ? WHERE id = ? AND status = 'queued'").run(now, now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only queued jobs can be canceled');
    return this.get(id);
  }
  expired(now = new Date()) {
    return this.db.prepare("SELECT * FROM video_export_jobs WHERE status = 'completed' AND expires_at <= ? ORDER BY expires_at").all(now.toISOString()).map(mapJob);
  }
  markCleaned(id, now = new Date()) {
    const at = now.toISOString();
    const result = this.db.prepare("UPDATE video_export_jobs SET status = 'cleaned', cleaned_at = ?, updated_at = ? WHERE id = ? AND status = 'completed'").run(at, at, id);
    if (Number(result.changes) !== 1) throw new Error('Completed video export was not available to clean');
    return this.get(id);
  }
  close() { this.db.close(); }
}
