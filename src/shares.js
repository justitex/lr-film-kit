import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// 分享相簿（D-084）：選好的照片產生一條秘密連結，期限到或撤銷後失效。
// 連結碼 32 字元 base64url（192 bits）只存在 Mac 的 data root；對外的分享服務
// 只憑連結碼讀這裡的清單，不能列出其他分享或碰到圖庫其餘部分。

export const SHARE_DAYS = Object.freeze([1, 7, 30]);
export const SHARE_PHOTO_LIMIT = 200;
export const MAX_SHARE_TITLE = 60;
export const MAX_SHARES_LISTED = 100;
const TOKEN = /^[A-Za-z0-9_-]{32}$/u;
const SHARE_ID = /^[a-f0-9-]{36}$/u;
const MEDIA_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isShareToken(value) {
  return TOKEN.test(String(value ?? ''));
}

export function normalizeShareRequest(body) {
  const days = Number(body?.days);
  if (!SHARE_DAYS.includes(days)) throw new TypeError(`期限只能是 ${SHARE_DAYS.join('／')} 天`);
  if (!Array.isArray(body?.mediaIds)) throw new TypeError('mediaIds 必須是陣列');
  const ids = [...new Set(body.mediaIds.map(String))];
  if (!ids.length) throw new TypeError('至少選一張照片');
  if (ids.length > SHARE_PHOTO_LIMIT) throw new TypeError(`一次最多 ${SHARE_PHOTO_LIMIT} 張`);
  if (!ids.every((id) => MEDIA_ID.test(id))) throw new TypeError('照片代號格式不正確');
  const title = String(body?.title ?? '').replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, MAX_SHARE_TITLE);
  return { days, ids, title };
}

export class ShareStore {
  constructor(databasePath, { now = () => Date.now(), token = () => randomBytes(24).toString('base64url') } = {}) {
    this.now = now;
    this.newToken = token;
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY,
        token TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS share_items (
        share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        media_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        export_job_id TEXT,
        PRIMARY KEY (share_id, position)
      );
    `);
  }

  // items: [{ mediaId, name, exportJobId|null }] in display order.
  create({ title = '', days, items }) {
    if (!SHARE_DAYS.includes(days)) throw new TypeError('Unsupported share duration');
    if (!items.length || items.length > SHARE_PHOTO_LIMIT) throw new TypeError('Unsupported share size');
    const id = randomUUID();
    const token = this.newToken();
    if (!isShareToken(token)) throw new Error('Share token generator returned an invalid token');
    const createdAt = this.now();
    const insertShare = this.db.prepare(
      'INSERT INTO shares (id, token, title, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    );
    const insertItem = this.db.prepare(
      'INSERT INTO share_items (share_id, position, media_id, name, export_job_id) VALUES (?, ?, ?, ?, ?)',
    );
    this.db.exec('BEGIN');
    try {
      insertShare.run(id, token, title, createdAt, createdAt + days * DAY_MS);
      items.forEach((item, index) => insertItem.run(id, index, item.mediaId, item.name ?? '', item.exportJobId ?? null));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.get(id);
  }

  #row(row) {
    if (!row) return null;
    const now = this.now();
    const items = this.db.prepare(
      'SELECT position, media_id, name, export_job_id FROM share_items WHERE share_id = ? ORDER BY position',
    ).all(row.id).map((item) => ({
      position: item.position, mediaId: item.media_id, name: item.name, exportJobId: item.export_job_id,
    }));
    const state = row.revoked_at ? 'revoked' : row.expires_at <= now ? 'expired' : 'active';
    return {
      id: row.id, token: row.token, title: row.title, state,
      createdAt: new Date(row.created_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      items,
    };
  }

  get(id) {
    if (!SHARE_ID.test(String(id ?? ''))) return null;
    return this.#row(this.db.prepare('SELECT * FROM shares WHERE id = ?').get(id));
  }

  // Only an active share is returned; expired and revoked ones look the same
  // as unknown tokens to the public side except for the "gone" status.
  byToken(token) {
    if (!isShareToken(token)) return { status: 'unknown', share: null };
    const share = this.#row(this.db.prepare('SELECT * FROM shares WHERE token = ?').get(token));
    if (!share) return { status: 'unknown', share: null };
    if (share.state !== 'active') return { status: 'gone', share: null };
    return { status: 'active', share };
  }

  list(limit = MAX_SHARES_LISTED) {
    const count = Math.min(MAX_SHARES_LISTED, Math.max(1, Number.parseInt(limit, 10) || MAX_SHARES_LISTED));
    return this.db.prepare('SELECT * FROM shares ORDER BY created_at DESC LIMIT ?').all(count).map((row) => this.#row(row));
  }

  revoke(id) {
    const share = this.get(id);
    if (!share) return null;
    if (!share.revokedAt) this.db.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?').run(this.now(), id);
    return this.get(id);
  }

  // Drop shares that ended more than `keepDays` ago so the list stays short.
  prune(keepDays = 30) {
    const cutoff = this.now() - keepDays * DAY_MS;
    const ids = this.db.prepare(
      'SELECT id FROM shares WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)',
    ).all(cutoff, cutoff).map((row) => row.id);
    for (const id of ids) {
      this.db.prepare('DELETE FROM share_items WHERE share_id = ?').run(id);
      this.db.prepare('DELETE FROM shares WHERE id = ?').run(id);
    }
    return ids.length;
  }
}
