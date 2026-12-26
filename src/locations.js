import { DatabaseSync } from 'node:sqlite';

const IDENTIFIER = /^[A-Za-z0-9_-]{8,128}$/u;
const PRECISIONS = new Set(['district', 'station']);

function identifier(value) {
  const text = String(value ?? '');
  if (!IDENTIFIER.test(text)) throw new TypeError('mediaId must be an opaque 8–128 character identifier');
  return text;
}

function coordinate(value, name, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new TypeError(`${name} must be between ${minimum} and ${maximum}`);
  }
  return number;
}

export function normalizeLocation(value = {}) {
  const name = String(value.name ?? '').trim();
  if (!name || name.length > 80) throw new TypeError('location name must contain 1–80 characters');
  const precision = String(value.precision ?? 'district');
  if (!PRECISIONS.has(precision)) throw new TypeError('precision must be district or station');
  return {
    name,
    precision,
    latitude: coordinate(value.latitude, 'latitude', -90, 90),
    longitude: coordinate(value.longitude, 'longitude', -180, 180),
  };
}

function mapRow(row) {
  if (!row) return null;
  return {
    mediaId: row.media_id,
    name: row.name,
    precision: row.precision,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    revision: Number(row.revision),
    updatedAt: row.updated_at,
  };
}

export class LocationStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS media_locations (
        media_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        precision TEXT NOT NULL CHECK (precision IN ('district', 'station')),
        latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
        longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
        revision INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS location_events (
        event_id TEXT PRIMARY KEY,
        media_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('created', 'overwritten')),
        location_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  getMany(mediaIds) {
    const unique = [...new Set(mediaIds.map(identifier))];
    const result = new Map();
    for (let offset = 0; offset < unique.length; offset += 500) {
      const ids = unique.slice(offset, offset + 500);
      if (!ids.length) continue;
      const rows = this.db.prepare(`
        SELECT * FROM media_locations WHERE media_id IN (${ids.map(() => '?').join(',')})
      `).all(...ids);
      for (const row of rows) result.set(row.media_id, mapRow(row));
    }
    return result;
  }

  applyBatch(mediaIds, value, { overwriteExisting = false, protectedMediaIds = [] } = {}) {
    const unique = [...new Set(mediaIds.map(identifier))];
    if (!unique.length || unique.length > 200) throw new TypeError('mediaIds must contain 1–200 items');
    const location = normalizeLocation(value);
    const protectedIds = new Set(protectedMediaIds.map(identifier));
    const updatedAt = new Date().toISOString();
    const applied = [];
    const skipped = [];

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const select = this.db.prepare('SELECT * FROM media_locations WHERE media_id = ?');
      const insert = this.db.prepare(`
        INSERT INTO media_locations
          (media_id, name, precision, latitude, longitude, revision, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?)
      `);
      const update = this.db.prepare(`
        UPDATE media_locations SET name = ?, precision = ?, latitude = ?, longitude = ?,
          revision = revision + 1, updated_at = ? WHERE media_id = ?
      `);
      const event = this.db.prepare(`
        INSERT INTO location_events (event_id, media_id, action, location_json, created_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const mediaId of unique) {
        const existing = select.get(mediaId);
        if (!overwriteExisting && (protectedIds.has(mediaId) || existing)) {
          skipped.push({ mediaId, reason: protectedIds.has(mediaId) ? 'source-gps' : 'existing-location' });
          continue;
        }
        if (existing) {
          update.run(location.name, location.precision, location.latitude, location.longitude, updatedAt, mediaId);
        } else {
          insert.run(mediaId, location.name, location.precision, location.latitude, location.longitude, updatedAt);
        }
        const saved = mapRow(select.get(mediaId));
        event.run(crypto.randomUUID(), mediaId, existing ? 'overwritten' : 'created', JSON.stringify(saved), updatedAt);
        applied.push(saved);
      }
      this.db.exec('COMMIT');
      return { applied, skipped };
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
