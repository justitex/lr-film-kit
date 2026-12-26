import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ACTIVE_STATUSES = new Set(['queued', 'running', 'paused']);

function boundedOptionalNumber(value, field, minimum, maximum) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new TypeError(`${field} must be between ${minimum} and ${maximum}`);
  }
  return number;
}

export function normalizeSimilarityJobRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Similarity job request must be a JSON object');
  }
  const hasMediaIds = Array.isArray(input.mediaIds);
  const folder = String(input.folder ?? '').normalize('NFC').trim();
  if (hasMediaIds === Boolean(folder)) {
    throw new TypeError('Exactly one of folder or mediaIds is required');
  }
  let mediaIds = null;
  if (hasMediaIds) {
    if (input.mediaIds.length < 1 || input.mediaIds.length > 10_000) {
      throw new TypeError('mediaIds must contain between 1 and 10000 items');
    }
    mediaIds = [...new Set(input.mediaIds.map((value) => String(value).trim()))];
    if (mediaIds.some((value) => !/^[A-Za-z0-9_-]+$/u.test(value))) {
      throw new TypeError('mediaIds contains an invalid media ID');
    }
  } else if (path.isAbsolute(folder) || folder.includes('\0') || folder.split('/').includes('..')) {
    throw new TypeError('folder must be a safe relative catalog folder');
  }
  const maximumGapSeconds = boundedOptionalNumber(
    input.maximumGapSeconds, 'maximumGapSeconds', 0.1, 30,
  );
  const maximumSpanSeconds = boundedOptionalNumber(
    input.maximumSpanSeconds, 'maximumSpanSeconds', 1, 120,
  );
  const maximumHammingDistance = boundedOptionalNumber(
    input.maximumHammingDistance, 'maximumHammingDistance', 0, 32,
  );
  return {
    folder: folder || null,
    mediaIds,
    includeSubfolders: input.includeSubfolders === true,
    visual: true,
    ...(maximumGapSeconds === null ? {} : { maximumGapSeconds }),
    ...(maximumSpanSeconds === null ? {} : { maximumSpanSeconds }),
    ...(maximumHammingDistance === null ? {} : { maximumHammingDistance }),
  };
}

function requestKey(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    request: JSON.parse(row.request_json),
    attempts: Number(row.attempts),
    completedUnits: Number(row.completed_units),
    totalUnits: Number(row.total_units),
    currentMediaId: row.current_media_id,
    pauseRequested: Boolean(row.pause_requested),
    cancelRequested: Boolean(row.cancel_requested),
    result: row.result_json ? JSON.parse(row.result_json) : null,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export class SimilarityJobStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS similarity_jobs (
        id TEXT PRIMARY KEY,
        request_key TEXT NOT NULL,
        request_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'canceled')),
        attempts INTEGER NOT NULL DEFAULT 0,
        completed_units INTEGER NOT NULL DEFAULT 0,
        total_units INTEGER NOT NULL DEFAULT 0,
        current_media_id TEXT,
        pause_requested INTEGER NOT NULL DEFAULT 0,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        result_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS similarity_jobs_status_created
        ON similarity_jobs(status, created_at);
      CREATE INDEX IF NOT EXISTS similarity_jobs_request_key
        ON similarity_jobs(request_key, created_at);
    `);
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE similarity_jobs
      SET status = CASE
            WHEN cancel_requested = 1 THEN 'canceled'
            WHEN pause_requested = 1 THEN 'paused'
            ELSE 'queued'
          END,
          completed_units = CASE WHEN pause_requested = 1 OR cancel_requested = 1
            THEN completed_units ELSE 0 END,
          current_media_id = NULL,
          pause_requested = 0,
          cancel_requested = 0,
          error = CASE WHEN pause_requested = 1 OR cancel_requested = 1
            THEN error ELSE '服務中斷後已安全重新排隊' END,
          updated_at = ?,
          started_at = CASE WHEN pause_requested = 1 OR cancel_requested = 1
            THEN started_at ELSE NULL END,
          finished_at = CASE WHEN cancel_requested = 1 THEN ? ELSE NULL END
      WHERE status = 'running'
    `).run(now, now);
  }

  enqueue(input) {
    const request = normalizeSimilarityJobRequest(input);
    const key = requestKey(request);
    const existing = this.db.prepare(`
      SELECT * FROM similarity_jobs
      WHERE request_key = ? AND status IN ('queued', 'running', 'paused')
      ORDER BY created_at DESC LIMIT 1
    `).get(key);
    if (existing) return mapJob(existing);
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO similarity_jobs
        (id, request_key, request_json, status, created_at, updated_at)
      VALUES (?, ?, ?, 'queued', ?, ?)
    `).run(id, key, JSON.stringify(request), now, now);
    return this.get(id);
  }

  get(id) {
    return mapJob(this.db.prepare('SELECT * FROM similarity_jobs WHERE id = ?').get(String(id)));
  }

  list(limit = 20) {
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    return this.db.prepare('SELECT * FROM similarity_jobs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit).map(mapJob);
  }

  claimNext() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(`
        SELECT id FROM similarity_jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1
      `).get();
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE similarity_jobs
        SET status = 'running', attempts = attempts + 1, completed_units = 0,
            current_media_id = NULL, pause_requested = 0, cancel_requested = 0,
            result_json = NULL, error = NULL, started_at = ?, finished_at = NULL, updated_at = ?
        WHERE id = ? AND status = 'queued'
      `).run(now, now, row.id);
      this.db.exec('COMMIT');
      return this.get(row.id);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  setPlan(id, totalUnits) {
    const total = Number(totalUnits);
    if (!Number.isSafeInteger(total) || total < 0 || total > 10_000) {
      throw new TypeError('totalUnits must be an integer between 0 and 10000');
    }
    this.db.prepare(`
      UPDATE similarity_jobs SET total_units = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(total, new Date().toISOString(), id);
    return this.get(id);
  }

  setProgress(id, completedUnits, currentMediaId = null) {
    const completed = Number(completedUnits);
    if (!Number.isSafeInteger(completed) || completed < 0) {
      throw new TypeError('completedUnits must be a non-negative integer');
    }
    this.db.prepare(`
      UPDATE similarity_jobs
      SET completed_units = MIN(?, total_units), current_media_id = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(completed, currentMediaId ? String(currentMediaId) : null, new Date().toISOString(), id);
  }

  directive(id) {
    const row = this.db.prepare(`
      SELECT status, pause_requested, cancel_requested FROM similarity_jobs WHERE id = ?
    `).get(id);
    if (!row || row.status !== 'running') return 'cancel';
    if (row.cancel_requested) return 'cancel';
    if (row.pause_requested) return 'pause';
    return null;
  }

  pause(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = CASE WHEN status = 'queued' THEN 'paused' ELSE status END,
          pause_requested = CASE WHEN status = 'running' THEN 1 ELSE 0 END,
          updated_at = ?
      WHERE id = ? AND status IN ('queued', 'running')
    `).run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only queued or running similarity jobs can be paused');
    return this.get(id);
  }

  resume(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = 'queued', completed_units = 0, current_media_id = NULL,
          pause_requested = 0, cancel_requested = 0, error = NULL,
          started_at = NULL, finished_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'paused'
    `).run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only paused similarity jobs can be resumed');
    return this.get(id);
  }

  cancel(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = CASE WHEN status IN ('queued', 'paused') THEN 'canceled' ELSE status END,
          cancel_requested = CASE WHEN status = 'running' THEN 1 ELSE 0 END,
          pause_requested = 0,
          updated_at = ?,
          finished_at = CASE WHEN status IN ('queued', 'paused') THEN ? ELSE finished_at END
      WHERE id = ? AND status IN ('queued', 'running', 'paused')
    `).run(now, now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only active similarity jobs can be canceled');
    return this.get(id);
  }

  settleDirective(id, directive) {
    if (!['pause', 'cancel', 'shutdown'].includes(directive)) {
      throw new TypeError('Unknown similarity worker directive');
    }
    const now = new Date().toISOString();
    const status = directive === 'pause' ? 'paused' : directive === 'cancel' ? 'canceled' : 'queued';
    const error = directive === 'shutdown' ? '服務停止後將安全續跑' : null;
    const result = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = ?, completed_units = CASE WHEN ? = 'queued' THEN 0 ELSE completed_units END,
          current_media_id = NULL, pause_requested = 0, cancel_requested = 0,
          error = ?, updated_at = ?, started_at = CASE WHEN ? = 'queued' THEN NULL ELSE started_at END,
          finished_at = CASE WHEN ? = 'canceled' THEN ? ELSE NULL END
      WHERE id = ? AND status = 'running'
    `).run(status, status, error, now, status, status, now, id);
    if (Number(result.changes) !== 1) throw new Error('Similarity job is not running');
    return this.get(id);
  }

  requeue(id, error) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = 'queued', completed_units = 0, current_media_id = NULL,
          pause_requested = 0, cancel_requested = 0, error = ?,
          updated_at = ?, started_at = NULL, finished_at = NULL
      WHERE id = ? AND status = 'running'
    `).run(error instanceof Error ? error.message : String(error), now, id);
    if (Number(result.changes) !== 1) throw new Error('Similarity job is not running');
    return this.get(id);
  }

  complete(id, result) {
    const now = new Date().toISOString();
    const changed = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = 'completed', completed_units = total_units, current_media_id = NULL,
          pause_requested = 0, cancel_requested = 0, result_json = ?, error = NULL,
          updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'running'
    `).run(JSON.stringify(result), now, now, id);
    if (Number(changed.changes) !== 1) throw new Error('Similarity job is not running');
    return this.get(id);
  }

  fail(id, error) {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE similarity_jobs
      SET status = 'failed', current_media_id = NULL, pause_requested = 0, cancel_requested = 0,
          error = ?, updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'running'
    `).run(error instanceof Error ? error.message : String(error), now, now, id);
    return this.get(id);
  }

  retry(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE similarity_jobs
      SET status = 'queued', completed_units = 0, current_media_id = NULL,
          pause_requested = 0, cancel_requested = 0, result_json = NULL, error = NULL,
          started_at = NULL, finished_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'failed'
    `).run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only failed similarity jobs can be retried');
    return this.get(id);
  }

  close() { this.db.close(); }
}

export class SimilarityAnalysisWorker {
  constructor(store, processor) {
    this.store = store;
    this.processor = processor;
    this.loopPromise = null;
    this.stopping = false;
  }

  get running() { return Boolean(this.loopPromise); }

  kick() {
    if (this.loopPromise || this.stopping) return false;
    this.loopPromise = this.run().finally(() => { this.loopPromise = null; });
    return true;
  }

  async run() {
    while (!this.stopping) {
      const job = this.store.claimNext();
      if (!job) break;
      const controls = {
        setPlan: (total) => this.store.setPlan(job.id, total),
        setProgress: (completed, mediaId) => this.store.setProgress(job.id, completed, mediaId),
        directive: () => this.stopping ? 'shutdown' : this.store.directive(job.id),
      };
      try {
        const result = await this.processor(job, controls);
        const directive = controls.directive();
        if (directive) this.store.settleDirective(job.id, directive);
        else this.store.complete(job.id, result);
      } catch (error) {
        const directive = controls.directive();
        if (directive) this.store.settleDirective(job.id, directive);
        else if (error?.retryable === true) {
          this.store.requeue(job.id, error);
          break;
        }
        else this.store.fail(job.id, error);
      }
    }
  }

  async stop() {
    this.stopping = true;
    await this.loopPromise;
  }

  async waitForIdle() { await this.loopPromise; }
}

export function isActiveSimilarityJob(job) {
  return Boolean(job && ACTIVE_STATUSES.has(job.status));
}
