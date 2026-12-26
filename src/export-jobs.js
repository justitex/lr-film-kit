import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const STATUSES = new Set(['queued', 'running', 'completed', 'failed', 'canceled']);

function boundedInteger(value, field, minimum, maximum) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new TypeError(`${field} must be an integer between ${minimum} and ${maximum}`);
  }
  return number;
}

export const EXPORT_SIZES = Object.freeze(['full', 1080, 2048, 2560, 3840]);
export const DEFAULT_NAME_TEMPLATE = '{name}-{profile}-r{rev}';
const NAME_TOKENS = new Set(['name', 'date', 'time', 'profile', 'rev']);

function nameTemplate(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_NAME_TEMPLATE;
  const template = String(value).trim();
  if (template.length > 80) throw new TypeError('檔名樣板最多 80 個字');
  for (const [, token] of template.matchAll(/\{([^{}]*)\}/gu)) {
    if (!NAME_TOKENS.has(token)) throw new TypeError(`檔名樣板有不認得的欄位 {${token}}；可用 {name} {date} {time} {profile} {rev}`);
  }
  if (/[{}]/u.test(template.replace(/\{[a-z]+\}/gu, ''))) throw new TypeError('檔名樣板的大括號沒有成對');
  return template || DEFAULT_NAME_TEMPLATE;
}

export function normalizeExportOptions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Export options must be a JSON object');
  }
  const size = input.size ?? 'full';
  if (!EXPORT_SIZES.includes(size)) throw new TypeError(`size must be one of ${EXPORT_SIZES.join(', ')}`);
  if (input.stripLocation !== undefined && typeof input.stripLocation !== 'boolean') {
    throw new TypeError('stripLocation must be a boolean');
  }
  return {
    size,
    quality: boundedInteger(input.quality ?? 95, 'quality', 70, 100),
    stripLocation: input.stripLocation ?? false,
    nameTemplate: nameTemplate(input.nameTemplate),
  };
}

function safeBaseName(name) {
  const cleaned = String(name).replace(/[\x00-\x1f/:\\]/g, '-').trim();
  return cleaned || 'photo';
}

// Capture time on the camera's local clock: captured_at is UTC, so it is shown
// in the photo's own capture time zone (falling back to this machine's zone).
function captureParts(capturedAt, timeZone) {
  const date = new Date(capturedAt ?? '');
  if (!capturedAt || Number.isNaN(date.getTime())) return { date: '', time: '' };
  const format = (zone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  let parts;
  try { parts = format(timeZone || undefined); } catch { parts = format(undefined); }
  return { date: `${parts.year}${parts.month}${parts.day}`, time: `${parts.hour}${parts.minute}${parts.second}` };
}

// The job id suffix keeps every output name unique, whatever the template.
export function exportOutputName(template, { photoName, capturedAt, captureTimezone, recipe, id }) {
  const parts = captureParts(capturedAt, captureTimezone);
  const values = {
    name: String(photoName ?? '').replace(/\.[A-Za-z0-9]{2,5}$/u, ''), date: parts.date, time: parts.time,
    profile: String(recipe.profile ?? ''), rev: String(recipe.revision),
  };
  const filled = template.replace(/\{([a-z]+)\}/gu, (_, token) => values[token] ?? '')
    .replace(/-{2,}/gu, '-').replace(/^[-_. ]+|[-_. ]+$/gu, '');
  return `${safeBaseName(filled).slice(0, 120)}-${id.slice(0, 8)}.jpg`;
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    photoId: row.photo_id,
    photoName: row.photo_name,
    status: row.status,
    recipe: JSON.parse(row.recipe_json),
    options: JSON.parse(row.options_json),
    attempts: Number(row.attempts),
    outputName: row.output_name,
    outputBytes: row.output_bytes === null ? null : Number(row.output_bytes),
    sha256: row.sha256,
    engine: row.engine,
    command: row.command_json ? JSON.parse(row.command_json) : null,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export class ExportJobStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS export_jobs (
        id TEXT PRIMARY KEY,
        photo_id TEXT NOT NULL,
        photo_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'canceled')),
        recipe_json TEXT NOT NULL,
        options_json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        output_name TEXT NOT NULL UNIQUE,
        output_bytes INTEGER,
        sha256 TEXT,
        engine TEXT,
        command_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS export_jobs_status_created ON export_jobs(status, created_at);
    `);
    this.db.prepare(`
      UPDATE export_jobs
      SET status = 'queued', updated_at = ?, started_at = NULL,
          error = '服務中斷後已安全重新排隊'
      WHERE status = 'running'
    `).run(new Date().toISOString());
  }

  enqueue({ photoId, photoName, capturedAt = null, captureTimezone = null, recipe, options }) {
    const normalizedOptions = normalizeExportOptions(options);
    if (!recipe || !Number.isSafeInteger(recipe.revision) || recipe.revision < 0) {
      throw new TypeError('A saved recipe snapshot is required');
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const outputName = exportOutputName(normalizedOptions.nameTemplate, {
      photoName, capturedAt, captureTimezone, recipe, id,
    });
    this.db.prepare(`
      INSERT INTO export_jobs
        (id, photo_id, photo_name, status, recipe_json, options_json, output_name, created_at, updated_at)
      VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `).run(id, photoId, photoName, JSON.stringify(recipe), JSON.stringify(normalizedOptions), outputName, now, now);
    return this.get(id);
  }

  get(id) {
    return mapJob(this.db.prepare('SELECT * FROM export_jobs WHERE id = ?').get(id));
  }

  list(limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
    return this.db.prepare('SELECT * FROM export_jobs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit).map(mapJob);
  }

  migratePhotoIds(migrations = []) {
    let updated = 0;
    const update = this.db.prepare('UPDATE export_jobs SET photo_id = ? WHERE photo_id = ?');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const { oldId, newId } of migrations) {
        if (!oldId || !newId || oldId === newId) continue;
        updated += Number(update.run(newId, oldId).changes);
      }
      this.db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  claimNext() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(`
        SELECT id FROM export_jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1
      `).get();
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE export_jobs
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

  complete(id, { outputBytes, sha256, engine, command }) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE export_jobs
      SET status = 'completed', output_bytes = ?, sha256 = ?, engine = ?, command_json = ?,
          error = NULL, updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'running'
    `).run(outputBytes, sha256, engine, JSON.stringify(command), now, now, id);
    if (Number(result.changes) !== 1) throw new Error('Export job is not running');
    return this.get(id);
  }

  fail(id, error) {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE export_jobs SET status = 'failed', error = ?, updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'running'
    `).run(error instanceof Error ? error.message : String(error), now, now, id);
    return this.get(id);
  }

  retry(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE export_jobs
      SET status = 'queued', error = NULL, updated_at = ?, started_at = NULL, finished_at = NULL
      WHERE id = ? AND status = 'failed'
    `).run(now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only failed jobs can be retried');
    return this.get(id);
  }

  cancel(id) {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE export_jobs SET status = 'canceled', updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'queued'
    `).run(now, now, id);
    if (Number(result.changes) !== 1) throw new RangeError('Only queued jobs can be canceled');
    return this.get(id);
  }

  close() {
    this.db.close();
  }
}

export function isExportStatus(value) {
  return STATUSES.has(value);
}
