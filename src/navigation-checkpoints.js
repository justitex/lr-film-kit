import { DatabaseSync } from 'node:sqlite';

const DEVICE_ID = /^[A-Za-z0-9_-]{8,128}$/u;
const MAX_TEXT = 512;
// Newline-joined multi-folder selection.
const MAX_FOLDERS_TEXT = 4096;
const NAVIGATION_FIELDS = [
  'workflow', 'folder', 'folders', 'format', 'camera', 'focal', 'editState', 'flag', 'rating', 'color',
  'query', 'interval', 'slice', 'selectedMediaId',
];

function validateDeviceId(deviceId) {
  const value = String(deviceId ?? '');
  if (!DEVICE_ID.test(value)) throw new TypeError('Invalid device ID');
  return value;
}

export function normalizeNavigation(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Navigation checkpoint must be an object');
  }
  const navigation = {};
  for (const field of NAVIGATION_FIELDS) {
    const raw = value[field];
    if (raw === null && field === 'selectedMediaId') {
      navigation[field] = null;
      continue;
    }
    const text = String(raw ?? '');
    if (text.length > (field === 'folders' ? MAX_FOLDERS_TEXT : MAX_TEXT)) throw new TypeError(`${field} is too long`);
    navigation[field] = text;
  }
  return navigation;
}

function mapRow(row) {
  if (!row) return null;
  return {
    deviceId: row.device_id,
    revision: Number(row.revision),
    updatedAt: row.updated_at,
    ...JSON.parse(row.navigation_json),
  };
}

export class NavigationCheckpointStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS navigation_checkpoints (
        device_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        navigation_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  get(deviceId) {
    const selected = validateDeviceId(deviceId);
    return mapRow(this.db.prepare(`
      SELECT * FROM navigation_checkpoints WHERE device_id = ?
    `).get(selected));
  }

  save(deviceId, value) {
    const selected = validateDeviceId(deviceId);
    const navigation = normalizeNavigation(value);
    const updatedAt = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO navigation_checkpoints (device_id, revision, navigation_json, updated_at)
      VALUES (?, 1, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        revision = navigation_checkpoints.revision + 1,
        navigation_json = excluded.navigation_json,
        updated_at = excluded.updated_at
    `).run(selected, JSON.stringify(navigation), updatedAt);
    return this.get(selected);
  }

  close() {
    this.db.close();
  }
}
