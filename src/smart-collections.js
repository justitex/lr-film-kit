import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Smart collections: a named set of library filter conditions, shared by every
// device. Stored next to the navigation checkpoints (navigation.sqlite), which
// the AppData backup already covers. Only conditions are saved, never photos,
// so new photos that match appear on their own.

export const SMART_COLLECTION_FILTERS = Object.freeze([
  'workflow', 'format', 'camera', 'focal', 'editState', 'flag', 'rating', 'color', 'query',
]);
export const SMART_COLLECTION_LIMIT = 50;
const NAME_MAX = 40;
const VALUE_MAX = 256;
const ID = /^[a-f0-9]{16}$/u;
const CHOICES = Object.freeze({
  editState: ['', 'edited', 'unedited'],
  flag: ['', 'pick', 'reject', 'quarantined'],
  rating: ['', '1', '2', '3', '4', '5'],
  color: ['', 'red', 'yellow', 'green', 'blue', 'purple'],
});

export function normalizeSmartCollectionName(value) {
  const name = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (!name) throw new TypeError('請輸入智慧相簿名稱');
  if ([...name].length > NAME_MAX) throw new TypeError(`名稱最多 ${NAME_MAX} 個字`);
  return name;
}

export function normalizeSmartCollectionFilters(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('篩選條件格式不正確');
  const filters = {};
  for (const field of SMART_COLLECTION_FILTERS) {
    const text = String(value[field] ?? '').trim();
    if (text.length > VALUE_MAX) throw new TypeError(`${field} is too long`);
    if (CHOICES[field] && !CHOICES[field].includes(text)) throw new TypeError(`Invalid ${field}`);
    filters[field] = text;
  }
  if (SMART_COLLECTION_FILTERS.every((field) => !filters[field])) throw new TypeError('沒有任何篩選條件，不需要存成智慧相簿');
  return filters;
}

function mapRow(row) {
  return {
    id: row.id,
    name: row.name,
    filters: JSON.parse(row.filters_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateId(id) {
  const value = String(id ?? '');
  if (!ID.test(value)) throw new TypeError('Invalid smart collection ID');
  return value;
}

export class SmartCollectionStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS smart_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        filters_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  list() {
    return this.db.prepare('SELECT * FROM smart_collections ORDER BY name COLLATE NOCASE, created_at')
      .all().map(mapRow);
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM smart_collections WHERE id = ?').get(validateId(id));
    return row ? mapRow(row) : null;
  }

  #assertUniqueName(name, exceptId = '') {
    const clash = this.db.prepare('SELECT id FROM smart_collections WHERE name = ? AND id != ?').get(name, exceptId);
    if (clash) throw new TypeError(`已有名為「${name}」的智慧相簿`);
  }

  create({ name, filters } = {}) {
    const cleanName = normalizeSmartCollectionName(name);
    const cleanFilters = normalizeSmartCollectionFilters(filters);
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM smart_collections').get();
    if (Number(count) >= SMART_COLLECTION_LIMIT) throw new TypeError(`智慧相簿最多 ${SMART_COLLECTION_LIMIT} 個`);
    this.#assertUniqueName(cleanName);
    const id = crypto.randomBytes(8).toString('hex');
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO smart_collections (id, name, filters_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
    `).run(id, cleanName, JSON.stringify(cleanFilters), now, now);
    return this.get(id);
  }

  update(id, { name, filters } = {}) {
    const existing = this.get(id);
    if (!existing) return null;
    const cleanName = name === undefined ? existing.name : normalizeSmartCollectionName(name);
    const cleanFilters = filters === undefined ? existing.filters : normalizeSmartCollectionFilters(filters);
    this.#assertUniqueName(cleanName, existing.id);
    this.db.prepare('UPDATE smart_collections SET name = ?, filters_json = ?, updated_at = ? WHERE id = ?')
      .run(cleanName, JSON.stringify(cleanFilters), new Date().toISOString(), existing.id);
    return this.get(existing.id);
  }

  delete(id) {
    return Number(this.db.prepare('DELETE FROM smart_collections WHERE id = ?').run(validateId(id)).changes) > 0;
  }

  close() {
    this.db.close();
  }
}
