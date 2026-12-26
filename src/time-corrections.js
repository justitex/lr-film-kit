import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Per-photo capture time corrections, for a camera whose clock was off. The
// RAW is never touched: the offset lives here and the catalog shows
// captured_at = camera time + offset. A photo has one offset; a newer batch
// replaces it rather than adding to it. Each batch records what it replaced,
// so it can be undone for the photos no later batch has taken over.

export const MAX_OFFSET_SECONDS = 20 * 366 * 24 * 3600;
const IDENTIFIER = /^[A-Za-z0-9_-]{8,128}$/u;
const BATCH_LIMIT = 20_000;

function identifier(value) {
  const text = String(value ?? '');
  if (!IDENTIFIER.test(text)) throw new TypeError('mediaId must be an opaque 8–128 character identifier');
  return text;
}

export function normalizeOffsetSeconds(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || Math.abs(number) > MAX_OFFSET_SECONDS) {
    throw new TypeError('校正差值須為 ±20 年內的整數秒');
  }
  return number;
}

function mapBatch(row) {
  if (!row) return null;
  return {
    id: row.batch_id,
    cameraModel: row.camera_model,
    offsetSeconds: Number(row.offset_seconds),
    scope: JSON.parse(row.scope_json),
    reference: row.reference_json ? JSON.parse(row.reference_json) : null,
    count: Number(row.item_count),
    createdAt: row.created_at,
    undoneAt: row.undone_at,
  };
}

export class TimeCorrectionStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS media_time_offsets (
        media_id TEXT PRIMARY KEY,
        offset_seconds INTEGER NOT NULL CHECK (offset_seconds <> 0),
        batch_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS time_correction_batches (
        batch_id TEXT PRIMARY KEY,
        camera_model TEXT,
        offset_seconds INTEGER NOT NULL,
        scope_json TEXT NOT NULL,
        reference_json TEXT,
        item_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        undone_at TEXT
      );
      CREATE TABLE IF NOT EXISTS time_correction_items (
        batch_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        previous_offset INTEGER,
        previous_batch_id TEXT,
        PRIMARY KEY (batch_id, media_id)
      );
    `);
  }

  // Map of mediaId → offset seconds, for every corrected photo.
  all() {
    return new Map(this.db.prepare('SELECT media_id, offset_seconds FROM media_time_offsets').all()
      .map((row) => [row.media_id, Number(row.offset_seconds)]));
  }

  getMany(mediaIds) {
    const unique = [...new Set(mediaIds.map(identifier))];
    const result = new Map();
    for (let start = 0; start < unique.length; start += 500) {
      const ids = unique.slice(start, start + 500);
      const rows = this.db.prepare(`
        SELECT media_id, offset_seconds FROM media_time_offsets WHERE media_id IN (${ids.map(() => '?').join(',')})
      `).all(...ids);
      for (const row of rows) result.set(row.media_id, Number(row.offset_seconds));
    }
    return result;
  }

  applyBatch({ mediaIds, offsetSeconds, cameraModel = null, scope = {}, reference = null }) {
    const unique = [...new Set(mediaIds.map(identifier))];
    if (!unique.length || unique.length > BATCH_LIMIT) throw new TypeError(`一次須校正 1–${BATCH_LIMIT} 張`);
    const offset = normalizeOffsetSeconds(offsetSeconds);
    const batchId = randomUUID();
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const select = this.db.prepare('SELECT offset_seconds, batch_id FROM media_time_offsets WHERE media_id = ?');
      const upsert = this.db.prepare(`
        INSERT INTO media_time_offsets (media_id, offset_seconds, batch_id, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(media_id) DO UPDATE SET offset_seconds = excluded.offset_seconds,
          batch_id = excluded.batch_id, updated_at = excluded.updated_at
      `);
      const remove = this.db.prepare('DELETE FROM media_time_offsets WHERE media_id = ?');
      const item = this.db.prepare(`
        INSERT INTO time_correction_items (batch_id, media_id, previous_offset, previous_batch_id) VALUES (?, ?, ?, ?)
      `);
      // An offset of 0 clears a correction; the batch still records what it
      // cleared, so the clearing can itself be undone.
      for (const mediaId of unique) {
        const existing = select.get(mediaId);
        item.run(batchId, mediaId, existing ? Number(existing.offset_seconds) : null, existing?.batch_id ?? null);
        if (offset === 0) remove.run(mediaId);
        else upsert.run(mediaId, offset, batchId, now);
      }
      this.db.prepare(`
        INSERT INTO time_correction_batches
          (batch_id, camera_model, offset_seconds, scope_json, reference_json, item_count, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(batchId, cameraModel, offset, JSON.stringify(scope), reference ? JSON.stringify(reference) : null, unique.length, now);
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    return this.batch(batchId);
  }

  batch(batchId) {
    return mapBatch(this.db.prepare('SELECT * FROM time_correction_batches WHERE batch_id = ?').get(String(batchId)));
  }

  batches(limit = 10) {
    const safe = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 10));
    return this.db.prepare('SELECT * FROM time_correction_batches ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(safe).map(mapBatch);
  }

  // Restores what the batch replaced, for photos whose correction still comes
  // from this batch. Photos a later batch re-corrected are left alone.
  undo(batchId) {
    const batch = this.batch(batchId);
    if (!batch) throw new RangeError('找不到這次校正');
    if (batch.undoneAt) throw new RangeError('這次校正已經撤銷');
    const restored = [];
    const kept = [];
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const items = this.db.prepare('SELECT * FROM time_correction_items WHERE batch_id = ?').all(batch.id);
      const current = this.db.prepare('SELECT offset_seconds, batch_id FROM media_time_offsets WHERE media_id = ?');
      const later = this.db.prepare(`
        SELECT 1 FROM time_correction_items i JOIN time_correction_batches b ON b.batch_id = i.batch_id
        WHERE i.media_id = ? AND b.undone_at IS NULL AND b.created_at > ? AND b.batch_id <> ? LIMIT 1
      `);
      const upsert = this.db.prepare(`
        INSERT INTO media_time_offsets (media_id, offset_seconds, batch_id, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(media_id) DO UPDATE SET offset_seconds = excluded.offset_seconds,
          batch_id = excluded.batch_id, updated_at = excluded.updated_at
      `);
      const remove = this.db.prepare('DELETE FROM media_time_offsets WHERE media_id = ?');
      for (const item of items) {
        const row = current.get(item.media_id);
        const ownedByBatch = batch.offsetSeconds === 0 ? !row : row?.batch_id === batch.id;
        if (!ownedByBatch || later.get(item.media_id, batch.createdAt, batch.id)) {
          kept.push(item.media_id);
          continue;
        }
        if (item.previous_offset === null) remove.run(item.media_id);
        else upsert.run(item.media_id, Number(item.previous_offset), item.previous_batch_id ?? batch.id, now);
        restored.push(item.media_id);
      }
      this.db.prepare('UPDATE time_correction_batches SET undone_at = ? WHERE batch_id = ?').run(now, batch.id);
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    return { batch: this.batch(batch.id), restored, kept };
  }

  migrateMediaIds(migrations = []) {
    let updated = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const offsets = this.db.prepare('UPDATE OR IGNORE media_time_offsets SET media_id = ? WHERE media_id = ?');
      const items = this.db.prepare('UPDATE OR IGNORE time_correction_items SET media_id = ? WHERE media_id = ?');
      for (const { oldId, newId } of migrations) {
        if (!oldId || !newId || oldId === newId) continue;
        updated += Number(offsets.run(newId, oldId).changes);
        items.run(newId, oldId);
      }
      this.db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
