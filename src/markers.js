import { DatabaseSync } from 'node:sqlite';

const FIELDS = new Set(['flag', 'rating', 'color']);
const FLAG_VALUES = new Set(['none', 'pick', 'reject']);
const COLOR_VALUES = new Set(['none', 'red', 'yellow', 'green', 'blue', 'purple']);
const IDENTIFIER = /^[A-Za-z0-9_-]{8,128}$/u;

export class MarkerConflictError extends Error {
  constructor(result) {
    super('Marker field was updated by another device');
    this.name = 'MarkerConflictError';
    this.result = result;
  }
}

function validateIdentifier(value, field) {
  const text = String(value ?? '');
  if (!IDENTIFIER.test(text)) throw new TypeError(`${field} must be an opaque 8–128 character identifier`);
  return text;
}

function normalizeValue(field, value) {
  if (field === 'flag') {
    const normalized = String(value ?? '');
    if (!FLAG_VALUES.has(normalized)) throw new TypeError('flag must be none, pick, or reject');
    return normalized;
  }
  if (field === 'color') {
    const normalized = String(value ?? '');
    if (!COLOR_VALUES.has(normalized)) throw new TypeError('color must be none, red, yellow, green, blue, or purple');
    return normalized;
  }
  const rating = Number(value);
  if (!Number.isSafeInteger(rating) || rating < 0 || rating > 5) {
    throw new TypeError('rating must be an integer between 0 and 5');
  }
  return rating;
}

function parseJson(value) {
  return value === null || value === undefined ? null : JSON.parse(value);
}

function stateFromRow(mediaId, row) {
  return {
    mediaId,
    flag: row?.flag ?? 'none',
    rating: Number(row?.rating ?? 0),
    color: row?.color ?? 'none',
    versions: {
      flag: Number(row?.flag_revision ?? 0),
      rating: Number(row?.rating_revision ?? 0),
      color: Number(row?.color_revision ?? 0),
    },
    updatedAt: row?.updated_at ?? null,
  };
}

function rejectReviewFromRow(row) {
  if (!row) return null;
  return {
    mediaId: row.media_id,
    status: row.status,
    rejectedAt: row.rejected_at,
    quarantinedAt: row.quarantined_at,
    deleteEligibleAt: row.delete_eligible_at,
    restoredAt: row.restored_at,
    updatedAt: row.updated_at,
  };
}

export class MarkerStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS media_markers (
        media_id TEXT PRIMARY KEY,
        flag TEXT NOT NULL DEFAULT 'none' CHECK (flag IN ('none', 'pick', 'reject')),
        rating INTEGER NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5),
        color TEXT NOT NULL DEFAULT 'none' CHECK (color IN ('none', 'red', 'yellow', 'green', 'blue', 'purple')),
        flag_revision INTEGER NOT NULL DEFAULT 0,
        rating_revision INTEGER NOT NULL DEFAULT 0,
        color_revision INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS marker_operations (
        operation_id TEXT PRIMARY KEY,
        media_id TEXT NOT NULL,
        field TEXT NOT NULL CHECK (field IN ('flag', 'rating', 'color')),
        base_version INTEGER NOT NULL,
        value_json TEXT NOT NULL,
        device_id TEXT NOT NULL,
        client_created_at TEXT,
        server_created_at TEXT NOT NULL,
        result TEXT NOT NULL CHECK (result IN ('applied', 'conflict')),
        resulting_version INTEGER,
        current_value_json TEXT,
        current_version INTEGER
      );
      CREATE INDEX IF NOT EXISTS marker_operations_media_created
        ON marker_operations(media_id, server_created_at);
      CREATE TABLE IF NOT EXISTS marker_conflict_resolutions (
        conflict_operation_id TEXT PRIMARY KEY,
        resolution_id TEXT NOT NULL UNIQUE,
        choice TEXT NOT NULL CHECK (choice IN ('local', 'server')),
        device_id TEXT NOT NULL,
        resolved_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reject_reviews (
        media_id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('pending_review', 'quarantined', 'restored')),
        rejected_at TEXT NOT NULL,
        quarantined_at TEXT,
        delete_eligible_at TEXT,
        restored_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS reject_reviews_status_eligible
        ON reject_reviews(status, delete_eligible_at);
      CREATE TABLE IF NOT EXISTS reject_review_events (
        event_id TEXT PRIMARY KEY,
        media_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('flagged', 'quarantined', 'restored')),
        device_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  _recordFlagReview(mediaId, flag, deviceId, eventId, now) {
    const existing = this.db.prepare('SELECT * FROM reject_reviews WHERE media_id = ?').get(mediaId);
    if (flag === 'reject') {
      if (existing?.status === 'quarantined') return;
      this.db.prepare(`
        INSERT INTO reject_reviews
          (media_id, status, rejected_at, quarantined_at, delete_eligible_at, restored_at, updated_at)
        VALUES (?, 'pending_review', ?, NULL, NULL, NULL, ?)
        ON CONFLICT(media_id) DO UPDATE SET
          status = 'pending_review', rejected_at = excluded.rejected_at,
          quarantined_at = NULL, delete_eligible_at = NULL, restored_at = NULL,
          updated_at = excluded.updated_at
      `).run(mediaId, now, now);
      this.db.prepare(`
        INSERT OR IGNORE INTO reject_review_events (event_id, media_id, action, device_id, created_at)
        VALUES (?, ?, 'flagged', ?, ?)
      `).run(eventId, mediaId, deviceId, now);
      return;
    }
    if (existing && existing.status !== 'restored') {
      this.db.prepare(`
        UPDATE reject_reviews
        SET status = 'restored', restored_at = ?, updated_at = ?
        WHERE media_id = ?
      `).run(now, now, mediaId);
      this.db.prepare(`
        INSERT OR IGNORE INTO reject_review_events (event_id, media_id, action, device_id, created_at)
        VALUES (?, ?, 'restored', ?, ?)
      `).run(eventId, mediaId, deviceId, now);
    }
  }

  rejectReview(mediaId) {
    return rejectReviewFromRow(
      this.db.prepare('SELECT * FROM reject_reviews WHERE media_id = ?').get(mediaId),
    );
  }

  getRejectReviews(mediaIds) {
    const unique = [...new Set(mediaIds.filter(Boolean))];
    const reviews = new Map();
    for (let offset = 0; offset < unique.length; offset += 500) {
      const ids = unique.slice(offset, offset + 500);
      if (ids.length === 0) continue;
      const placeholders = ids.map(() => '?').join(',');
      const rows = this.db.prepare(`
        SELECT * FROM reject_reviews WHERE media_id IN (${placeholders})
      `).all(...ids);
      for (const row of rows) reviews.set(row.media_id, rejectReviewFromRow(row));
    }
    return reviews;
  }

  listRejectReviews(status = 'pending_review', now = new Date()) {
    if (!['pending_review', 'quarantined', 'eligible', 'restored'].includes(status)) {
      throw new TypeError('status must be pending_review, quarantined, eligible, or restored');
    }
    const rows = status === 'eligible'
      ? this.db.prepare(`
          SELECT * FROM reject_reviews
          WHERE status = 'quarantined' AND delete_eligible_at <= ?
          ORDER BY delete_eligible_at, media_id
        `).all(now.toISOString())
      : this.db.prepare(`
          SELECT * FROM reject_reviews WHERE status = ? ORDER BY updated_at, media_id
        `).all(status);
    return rows.map(rejectReviewFromRow);
  }

  quarantineReject(mediaIdInput, input, nowInput = new Date()) {
    const mediaId = validateIdentifier(mediaIdInput, 'mediaId');
    const eventId = validateIdentifier(input?.eventId, 'eventId');
    const deviceId = validateIdentifier(input?.deviceId, 'deviceId');
    const now = new Date(nowInput);
    if (Number.isNaN(now.getTime())) throw new TypeError('now must be a valid date');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const duplicate = this.db.prepare('SELECT * FROM reject_review_events WHERE event_id = ?').get(eventId);
      if (duplicate) {
        if (duplicate.media_id !== mediaId || duplicate.action !== 'quarantined') {
          throw new TypeError('eventId was already used for a different reject action');
        }
        const result = { duplicate: true, marker: this.get(mediaId), rejectReview: this.rejectReview(mediaId) };
        this.db.exec('COMMIT');
        return result;
      }
      const marker = this.get(mediaId);
      const review = this.rejectReview(mediaId);
      if (marker.flag !== 'reject' || review?.status !== 'pending_review') {
        throw new RangeError('Reject must be pending review before quarantine');
      }
      const quarantinedAt = now.toISOString();
      const deleteEligibleAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
      this.db.prepare(`
        UPDATE reject_reviews
        SET status = 'quarantined', quarantined_at = ?, delete_eligible_at = ?,
            restored_at = NULL, updated_at = ?
        WHERE media_id = ?
      `).run(quarantinedAt, deleteEligibleAt, quarantinedAt, mediaId);
      this.db.prepare(`
        INSERT INTO reject_review_events (event_id, media_id, action, device_id, created_at)
        VALUES (?, ?, 'quarantined', ?, ?)
      `).run(eventId, mediaId, deviceId, quarantinedAt);
      const result = { duplicate: false, marker, rejectReview: this.rejectReview(mediaId) };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * One-step "delete" for the viewer: flags the item as Reject (if needed) and
   * confirms the 30-day logical quarantine in a single transaction. The
   * confirmation dialog in the client is the second confirmation; the NAS
   * original is never touched and restoreReject undoes it.
   */
  discard(mediaIdInput, input, nowInput = new Date()) {
    const mediaId = validateIdentifier(mediaIdInput, 'mediaId');
    const eventId = validateIdentifier(input?.eventId, 'eventId');
    const deviceId = validateIdentifier(input?.deviceId, 'deviceId');
    const now = new Date(nowInput);
    if (Number.isNaN(now.getTime())) throw new TypeError('now must be a valid date');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const duplicate = this.db.prepare('SELECT * FROM reject_review_events WHERE event_id = ?').get(eventId);
      if (duplicate) {
        if (duplicate.media_id !== mediaId || duplicate.action !== 'quarantined') {
          throw new TypeError('eventId was already used for a different reject action');
        }
        const result = { duplicate: true, marker: this.get(mediaId), rejectReview: this.rejectReview(mediaId) };
        this.db.exec('COMMIT');
        return result;
      }
      this.db.prepare('INSERT OR IGNORE INTO media_markers (media_id) VALUES (?)').run(mediaId);
      const timestamp = now.toISOString();
      if (this.rejectReview(mediaId)?.status !== 'quarantined') {
        const marker = this.get(mediaId);
        const flagEventId = `${eventId}-flag`;
        if (marker.flag !== 'reject') {
          const resultingVersion = marker.versions.flag + 1;
          this.db.prepare(`
            UPDATE media_markers SET flag = 'reject', flag_revision = ?, updated_at = ? WHERE media_id = ?
          `).run(resultingVersion, timestamp, mediaId);
          this.db.prepare(`
            INSERT INTO marker_operations
              (operation_id, media_id, field, base_version, value_json, device_id,
               client_created_at, server_created_at, result, resulting_version,
               current_value_json, current_version)
            VALUES (?, ?, 'flag', ?, ?, ?, ?, ?, 'applied', ?, ?, ?)
          `).run(
            flagEventId, mediaId, marker.versions.flag, JSON.stringify('reject'), deviceId,
            timestamp, timestamp, resultingVersion, JSON.stringify('reject'), resultingVersion,
          );
        }
        if (this.rejectReview(mediaId)?.status !== 'pending_review') {
          this._recordFlagReview(mediaId, 'reject', deviceId, flagEventId, timestamp);
        }
        const deleteEligibleAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
        this.db.prepare(`
          UPDATE reject_reviews
          SET status = 'quarantined', quarantined_at = ?, delete_eligible_at = ?,
              restored_at = NULL, updated_at = ?
          WHERE media_id = ?
        `).run(timestamp, deleteEligibleAt, timestamp, mediaId);
        this.db.prepare(`
          INSERT INTO reject_review_events (event_id, media_id, action, device_id, created_at)
          VALUES (?, ?, 'quarantined', ?, ?)
        `).run(eventId, mediaId, deviceId, timestamp);
      }
      const result = { duplicate: false, marker: this.get(mediaId), rejectReview: this.rejectReview(mediaId) };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Media currently in logical quarantine; hidden from the library by default. */
  quarantinedIds() {
    return this.db.prepare(`
      SELECT media_id FROM reject_reviews WHERE status = 'quarantined' ORDER BY media_id
    `).all().map((row) => row.media_id);
  }

  restoreReject(mediaIdInput, input, nowInput = new Date()) {
    const mediaId = validateIdentifier(mediaIdInput, 'mediaId');
    const eventId = validateIdentifier(input?.eventId, 'eventId');
    const deviceId = validateIdentifier(input?.deviceId, 'deviceId');
    const now = new Date(nowInput);
    if (Number.isNaN(now.getTime())) throw new TypeError('now must be a valid date');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const duplicate = this.db.prepare('SELECT * FROM reject_review_events WHERE event_id = ?').get(eventId);
      if (duplicate) {
        if (duplicate.media_id !== mediaId || duplicate.action !== 'restored') {
          throw new TypeError('eventId was already used for a different reject action');
        }
        const result = { duplicate: true, marker: this.get(mediaId), rejectReview: this.rejectReview(mediaId) };
        this.db.exec('COMMIT');
        return result;
      }
      const review = this.rejectReview(mediaId);
      if (!review || !['pending_review', 'quarantined'].includes(review.status)) {
        throw new RangeError('Reject review is not active');
      }
      const marker = this.get(mediaId);
      const resultingVersion = marker.versions.flag + 1;
      const timestamp = now.toISOString();
      this.db.prepare(`
        UPDATE media_markers SET flag = 'none', flag_revision = ?, updated_at = ? WHERE media_id = ?
      `).run(resultingVersion, timestamp, mediaId);
      this.db.prepare(`
        INSERT INTO marker_operations
          (operation_id, media_id, field, base_version, value_json, device_id,
           server_created_at, result, resulting_version, current_value_json, current_version)
        VALUES (?, ?, 'flag', ?, '"none"', ?, ?, 'applied', ?, '"none"', ?)
      `).run(eventId, mediaId, marker.versions.flag, deviceId, timestamp, resultingVersion, resultingVersion);
      this.db.prepare(`
        UPDATE reject_reviews SET status = 'restored', restored_at = ?, updated_at = ? WHERE media_id = ?
      `).run(timestamp, timestamp, mediaId);
      this.db.prepare(`
        INSERT INTO reject_review_events (event_id, media_id, action, device_id, created_at)
        VALUES (?, ?, 'restored', ?, ?)
      `).run(eventId, mediaId, deviceId, timestamp);
      const result = { duplicate: false, marker: this.get(mediaId), rejectReview: this.rejectReview(mediaId) };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(mediaId) {
    const row = this.db.prepare('SELECT * FROM media_markers WHERE media_id = ?').get(mediaId);
    return stateFromRow(mediaId, row);
  }

  getMany(mediaIds) {
    const unique = [...new Set(mediaIds.filter(Boolean))];
    const states = new Map(unique.map((id) => [id, stateFromRow(id)]));
    for (let offset = 0; offset < unique.length; offset += 500) {
      const ids = unique.slice(offset, offset + 500);
      if (ids.length === 0) continue;
      const placeholders = ids.map(() => '?').join(',');
      const rows = this.db.prepare(`SELECT * FROM media_markers WHERE media_id IN (${placeholders})`).all(...ids);
      for (const row of rows) states.set(row.media_id, stateFromRow(row.media_id, row));
    }
    return states;
  }

  matchingIds({ flag = '', minimumRating = '', color = '' } = {}) {
    const clauses = [];
    const parameters = [];
    if (flag) {
      if (!['pick', 'reject'].includes(flag)) throw new TypeError('flag filter must be pick or reject');
      clauses.push('flag = ?');
      parameters.push(flag);
    }
    if (minimumRating !== '' && minimumRating !== null && minimumRating !== undefined) {
      const rating = Number(minimumRating);
      if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5) {
        throw new TypeError('minimumRating filter must be between 1 and 5');
      }
      clauses.push('rating >= ?');
      parameters.push(rating);
    }
    if (color) {
      if (!COLOR_VALUES.has(color) || color === 'none') throw new TypeError('color filter is invalid');
      clauses.push('color = ?');
      parameters.push(color);
    }
    if (clauses.length === 0) return null;
    return this.db.prepare(`
      SELECT media_id FROM media_markers WHERE ${clauses.join(' AND ')} ORDER BY media_id
    `).all(...parameters).map((row) => row.media_id);
  }

  operation(operationId) {
    const row = this.db.prepare('SELECT * FROM marker_operations WHERE operation_id = ?').get(operationId);
    if (!row) return null;
    return {
      operationId: row.operation_id,
      mediaId: row.media_id,
      field: row.field,
      baseVersion: Number(row.base_version),
      value: parseJson(row.value_json),
      result: row.result,
      resultingVersion: row.resulting_version === null ? null : Number(row.resulting_version),
      currentValue: parseJson(row.current_value_json),
      currentVersion: row.current_version === null ? null : Number(row.current_version),
    };
  }

  apply(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('operation must be an object');
    const operationId = validateIdentifier(input.operationId, 'operationId');
    const mediaId = validateIdentifier(input.mediaId, 'mediaId');
    const deviceId = validateIdentifier(input.deviceId, 'deviceId');
    const field = String(input.field ?? '');
    if (!FIELDS.has(field)) throw new TypeError('field must be flag, rating, or color');
    const value = normalizeValue(field, input.value);
    const baseVersion = Number(input.baseVersion);
    if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) {
      throw new TypeError('baseVersion must be a non-negative integer');
    }
    const clientCreatedAt = input.clientCreatedAt && !Number.isNaN(Date.parse(input.clientCreatedAt))
      ? new Date(input.clientCreatedAt).toISOString()
      : null;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const duplicate = this.operation(operationId);
      if (duplicate) {
        const result = { ...duplicate, duplicate: true, marker: this.get(duplicate.mediaId) };
        this.db.exec('COMMIT');
        if (duplicate.result === 'conflict') throw new MarkerConflictError(result);
        return result;
      }
      this.db.prepare('INSERT OR IGNORE INTO media_markers (media_id) VALUES (?)').run(mediaId);
      const current = this.get(mediaId);
      const currentVersion = current.versions[field];
      const currentValue = current[field];
      const now = new Date().toISOString();
      if (baseVersion !== currentVersion && value !== currentValue) {
        this.db.prepare(`
          INSERT INTO marker_operations
            (operation_id, media_id, field, base_version, value_json, device_id,
             client_created_at, server_created_at, result, current_value_json, current_version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'conflict', ?, ?)
        `).run(
          operationId, mediaId, field, baseVersion, JSON.stringify(value), deviceId,
          clientCreatedAt, now, JSON.stringify(currentValue), currentVersion,
        );
        const result = {
          operationId, mediaId, field, baseVersion, value,
          result: 'conflict', currentValue, currentVersion,
          marker: current,
        };
        this.db.exec('COMMIT');
        throw new MarkerConflictError(result);
      }

      let resultingVersion = currentVersion;
      if (baseVersion === currentVersion) {
        resultingVersion += 1;
        this.db.prepare(`
          UPDATE media_markers
          SET ${field} = ?, ${field}_revision = ?, updated_at = ?
          WHERE media_id = ?
        `).run(value, resultingVersion, now, mediaId);
      }
      this.db.prepare(`
        INSERT INTO marker_operations
          (operation_id, media_id, field, base_version, value_json, device_id,
           client_created_at, server_created_at, result, resulting_version,
           current_value_json, current_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?, ?)
      `).run(
        operationId, mediaId, field, baseVersion, JSON.stringify(value), deviceId,
        clientCreatedAt, now, resultingVersion, JSON.stringify(value), resultingVersion,
      );
      if (field === 'flag' && baseVersion === currentVersion) {
        this._recordFlagReview(mediaId, value, deviceId, operationId, now);
      }
      const result = {
        operationId, mediaId, field, baseVersion, value,
        result: 'applied', resultingVersion, marker: this.get(mediaId), duplicate: false,
      };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  conflicts(mediaId = null) {
    const rows = mediaId
      ? this.db.prepare(`
          SELECT operations.* FROM marker_operations operations
          LEFT JOIN marker_conflict_resolutions resolutions
            ON resolutions.conflict_operation_id = operations.operation_id
          WHERE operations.result = 'conflict' AND resolutions.conflict_operation_id IS NULL
            AND operations.media_id = ?
          ORDER BY operations.server_created_at
        `).all(mediaId)
      : this.db.prepare(`
          SELECT operations.* FROM marker_operations operations
          LEFT JOIN marker_conflict_resolutions resolutions
            ON resolutions.conflict_operation_id = operations.operation_id
          WHERE operations.result = 'conflict' AND resolutions.conflict_operation_id IS NULL
          ORDER BY operations.server_created_at
        `).all();
    return rows.map((row) => ({
      operationId: row.operation_id,
      mediaId: row.media_id,
      field: row.field,
      attemptedValue: parseJson(row.value_json),
      baseVersion: Number(row.base_version),
      currentValue: parseJson(row.current_value_json),
      currentVersion: Number(row.current_version),
      deviceId: row.device_id,
      createdAt: row.server_created_at,
    }));
  }

  resolveConflict(conflictOperationId, input) {
    const operationId = validateIdentifier(conflictOperationId, 'conflictOperationId');
    const resolutionId = validateIdentifier(input?.resolutionId, 'resolutionId');
    const deviceId = validateIdentifier(input?.deviceId, 'deviceId');
    const choice = String(input?.choice ?? '');
    if (!['local', 'server'].includes(choice)) throw new TypeError('choice must be local or server');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare(`
        SELECT * FROM marker_conflict_resolutions
        WHERE conflict_operation_id = ? OR resolution_id = ?
      `).get(operationId, resolutionId);
      const conflict = this.db.prepare(`
        SELECT * FROM marker_operations WHERE operation_id = ? AND result = 'conflict'
      `).get(operationId);
      if (!conflict) throw new RangeError('Marker conflict not found');
      if (existing) {
        this.db.exec('COMMIT');
        return { duplicate: true, choice: existing.choice, marker: this.get(conflict.media_id) };
      }

      const now = new Date().toISOString();
      if (choice === 'local') {
        const current = this.get(conflict.media_id);
        const field = conflict.field;
        const value = parseJson(conflict.value_json);
        const resultingVersion = current.versions[field] + 1;
        this.db.prepare(`
          UPDATE media_markers SET ${field} = ?, ${field}_revision = ?, updated_at = ?
          WHERE media_id = ?
        `).run(value, resultingVersion, now, conflict.media_id);
        this.db.prepare(`
          INSERT INTO marker_operations
            (operation_id, media_id, field, base_version, value_json, device_id,
             server_created_at, result, resulting_version, current_value_json, current_version)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?, ?)
        `).run(
          resolutionId, conflict.media_id, field, current.versions[field], conflict.value_json,
          deviceId, now, resultingVersion, conflict.value_json, resultingVersion,
        );
        if (field === 'flag') {
          this._recordFlagReview(conflict.media_id, value, deviceId, resolutionId, now);
        }
      }
      this.db.prepare(`
        INSERT INTO marker_conflict_resolutions
          (conflict_operation_id, resolution_id, choice, device_id, resolved_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(operationId, resolutionId, choice, deviceId, now);
      const result = { duplicate: false, choice, marker: this.get(conflict.media_id) };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  migrateMediaIds(migrations = []) {
    let updated = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const { oldId, newId } of migrations) {
        if (!oldId || !newId || oldId === newId) continue;
        const oldState = this.db.prepare('SELECT * FROM media_markers WHERE media_id = ?').get(oldId);
        if (oldState) {
          this.db.prepare(`
            INSERT OR IGNORE INTO media_markers
              (media_id, flag, rating, color, flag_revision, rating_revision, color_revision, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            newId, oldState.flag, oldState.rating, oldState.color,
            oldState.flag_revision, oldState.rating_revision, oldState.color_revision, oldState.updated_at,
          );
          updated += 1;
        }
        this.db.prepare('UPDATE marker_operations SET media_id = ? WHERE media_id = ?').run(newId, oldId);
        const oldReview = this.db.prepare('SELECT 1 FROM reject_reviews WHERE media_id = ?').get(oldId);
        const newReview = this.db.prepare('SELECT 1 FROM reject_reviews WHERE media_id = ?').get(newId);
        if (oldReview && !newReview) {
          this.db.prepare('UPDATE reject_reviews SET media_id = ? WHERE media_id = ?').run(newId, oldId);
        }
        this.db.prepare('UPDATE reject_review_events SET media_id = ? WHERE media_id = ?').run(newId, oldId);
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
