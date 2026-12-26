import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// 隨機回憶 layouts kept on the Mac so any device can look at them, share them
// again or carry on editing. A layout is its settings (which photos, the
// template, size, framing, signature text) plus the finished JPEG pieces as
// rendered in the browser that saved it. Nothing is generated here.

export const MAX_LAYOUT_PIECES = 3;
export const MAX_PIECE_BYTES = 8 * 1024 * 1024;
export const MAX_LAYOUT_JSON = 32 * 1024;
export const MAX_SAVED_LAYOUTS = 200;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/u;
const LAYOUT_ID = /^[a-f0-9-]{36}$/u;
const SHORT_KEY = /^[A-Za-z0-9:_-]{1,32}$/u;

function key(value, fallback) {
  const text = String(value ?? '');
  return SHORT_KEY.test(text) ? text : fallback;
}

function finite(value, minimum, maximum) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : null;
}

// Only the fields the page needs to rebuild the layout; everything else is
// dropped. The signature logo (an image) is not kept, only its text settings.
export function normalizeLayout(input) {
  if (!input || typeof input !== 'object') throw new TypeError('排版內容格式不正確');
  const photoIds = Array.isArray(input.photoIds) ? input.photoIds.map(String).filter((id) => IDENTIFIER.test(id)) : [];
  if (photoIds.length < 1 || photoIds.length > 6) throw new TypeError('排版須有 1–6 張照片');
  const adjusts = {};
  for (const id of photoIds) {
    const adjust = input.adjusts?.[id];
    if (!adjust || typeof adjust !== 'object') continue;
    const zoom = finite(adjust.zoom, 1, 4);
    const cx = finite(adjust.cx, 0, 1);
    const cy = finite(adjust.cy, 0, 1);
    adjusts[id] = { zoom: zoom ?? 1, ...(cx === null ? {} : { cx }), ...(cy === null ? {} : { cy }) };
  }
  const signature = input.signature && typeof input.signature === 'object' ? {
    enabled: Boolean(input.signature.enabled),
    text: String(input.signature.text ?? '').slice(0, 40),
    position: key(input.signature.position, 'br'),
    size: key(input.signature.size, 'medium'),
    font: key(input.signature.font, 'serif'),
    color: key(input.signature.color, 'white'),
    photos: input.signature.photos !== false,
  } : null;
  const layout = {
    photoIds,
    templateKey: key(input.templateKey, ''),
    ratioKey: key(input.ratioKey, '4:5'),
    platform: key(input.platform, 'ig'),
    gutterKey: key(input.gutterKey, 'thin'),
    backgroundKey: key(input.backgroundKey, 'white'),
    harmony: input.harmony !== false,
    adjusts,
    signature,
    day: /^\d{4}-\d{2}-\d{2}$/u.test(String(input.day ?? '')) ? String(input.day) : null,
  };
  if (JSON.stringify(layout).length > MAX_LAYOUT_JSON) throw new TypeError('排版內容太大');
  return layout;
}

// pieces: base64 JPEG strings (data: URL prefix allowed), left to right.
export function decodePieces(pieces) {
  if (!Array.isArray(pieces) || pieces.length < 1 || pieces.length > MAX_LAYOUT_PIECES) {
    throw new TypeError(`排版圖片須為 1–${MAX_LAYOUT_PIECES} 張`);
  }
  return pieces.map((piece) => {
    const text = String(piece ?? '').replace(/^data:image\/jpeg;base64,/u, '');
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length < 4 || bytes.length > MAX_PIECE_BYTES) throw new TypeError('排版圖片大小不正確');
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new TypeError('排版圖片須為 JPEG');
    return bytes;
  });
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.layout_id,
    title: row.title,
    pieces: Number(row.piece_count),
    width: Number(row.width),
    height: Number(row.height),
    createdAt: row.created_at,
    layout: JSON.parse(row.layout_json),
  };
}

export class MemoryLayoutStore {
  constructor(databasePath = ':memory:', filesRoot = null) {
    this.filesRoot = filesRoot;
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_layouts (
        layout_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        layout_json TEXT NOT NULL,
        piece_count INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  list(limit = 60) {
    const safe = Math.min(MAX_SAVED_LAYOUTS, Math.max(1, Number.parseInt(limit, 10) || 60));
    return this.db.prepare('SELECT * FROM memory_layouts ORDER BY created_at DESC, rowid DESC LIMIT ?').all(safe).map(mapRow);
  }

  get(id) {
    if (!LAYOUT_ID.test(String(id))) return null;
    return mapRow(this.db.prepare('SELECT * FROM memory_layouts WHERE layout_id = ?').get(String(id)));
  }

  piecePath(id, index) {
    if (!this.filesRoot || !LAYOUT_ID.test(String(id)) || !Number.isSafeInteger(index)) return null;
    return path.join(this.filesRoot, String(id), `piece-${index + 1}.jpg`);
  }

  // Writes the pieces first (to a temporary folder renamed into place), then
  // the row, so a listed layout always has its pictures.
  async save({ title = '', layout, pieces, width, height }) {
    const clean = normalizeLayout(layout);
    const bytes = decodePieces(pieces);
    const w = Number.parseInt(width, 10);
    const h = Number.parseInt(height, 10);
    if (!(w > 0 && w <= 10_000 && h > 0 && h <= 10_000)) throw new TypeError('排版尺寸不正確');
    const id = randomUUID();
    const folder = path.join(this.filesRoot, id);
    const temporary = path.join(this.filesRoot, `.${id}`);
    await mkdir(temporary, { recursive: true });
    try {
      await Promise.all(bytes.map((piece, index) => writeFile(path.join(temporary, `piece-${index + 1}.jpg`), piece, { flag: 'wx' })));
      await rename(temporary, folder);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
    const name = String(title ?? '').trim().slice(0, 60) || (clean.day ? `${clean.day} 回憶` : '回憶');
    this.db.prepare(`
      INSERT INTO memory_layouts (layout_id, title, layout_json, piece_count, width, height, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, JSON.stringify(clean), bytes.length, w, h, new Date().toISOString());
    await this.trim();
    return this.get(id);
  }

  async delete(id) {
    const layout = this.get(id);
    if (!layout) return false;
    this.db.prepare('DELETE FROM memory_layouts WHERE layout_id = ?').run(layout.id);
    if (this.filesRoot) await rm(path.join(this.filesRoot, layout.id), { recursive: true, force: true });
    return true;
  }

  // Keeps the newest MAX_SAVED_LAYOUTS.
  async trim() {
    const old = this.db.prepare(`
      SELECT layout_id FROM memory_layouts ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
    `).all(MAX_SAVED_LAYOUTS);
    for (const row of old) await this.delete(row.layout_id);
  }

  async readPiece(id, index) {
    const layout = this.get(id);
    if (!layout || index < 0 || index >= layout.pieces) return null;
    return readFile(this.piecePath(layout.id, index));
  }

  close() {
    this.db.close();
  }
}
