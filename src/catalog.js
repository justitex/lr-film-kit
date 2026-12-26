import { createHash, randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { libraryStatus } from './library-status.js';
import { resolveInside } from './path-policy.js';

const EXTENSION_TYPES = new Map([
  ['.arw', 'raw'], ['.dng', 'raw'],
  ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'],
  ['.mp4', 'video'],
]);
// Derived files may live beside a shoot for visual comparison, but they are
// not independent library assets.  Keeping these folders out of the catalog
// avoids showing both the source capture and its rendered reference as if
// they were two different photos.
const SKIPPED_DIRECTORIES = new Set([
  '@eaDir', '#recycle', '.snapshot', '_輸出', 'RAW轉風格', 'FL2 FL3', '_cull_report',
]);
// Sony XAVC card layout: CLIP holds the real videos, THMBNL/SUB beside it are
// camera-generated thumbnails and proxies that Lightroom does not import.
const CLIP_SIBLING_DIRECTORIES = new Set(['THMBNL', 'SUB']);
const WORKFLOWS = new Set(['隨手拍', '活動', 'event']);

function workflowForRoot(root) {
  const name = path.basename(path.resolve(root)).trim();
  if (name.toLocaleLowerCase('en-US') === 'event') return 'event';
  return WORKFLOWS.has(name) ? name : null;
}

function digest(value, length = 24) {
  return createHash('sha256').update(value).digest('base64url').slice(0, length);
}

function parseLabelList(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch { return []; }
}

function normalizedRelative(value) {
  return path.normalize(value).normalize('NFC');
}

export function mediaId(relativePath) {
  return digest(`media:${normalizedRelative(relativePath)}`);
}

export function captureGroupId(relativeDirectory, stem) {
  return digest(`capture:${normalizedRelative(path.join(relativeDirectory, stem))}`);
}

export function legacyGroupedId(relativeDirectory, stem) {
  return digest(normalizedRelative(path.join(relativeDirectory, stem)));
}

export function catalogRootKey(root) {
  return digest(path.resolve(root), 32);
}

function clampInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function workflowForFolder(folder, rootWorkflow = null, extraLabels = null) {
  const [top = ''] = String(folder).split(path.sep);
  // Each extra source (e.g. a folder on another Mac) is its own category,
  // named by its label, with no folder naming rule.
  if (extraLabels?.has(top)) return top;
  return WORKFLOWS.has(top) ? top : rootWorkflow;
}

// Extra sources appear as one top-level folder each, named by their label.
// The label is part of every media ID below it, so it must never change.
export function normalizeExtraSources(sources = [], primaryRoot = null) {
  const seen = new Set();
  return Object.freeze(sources.map((source) => {
    const label = String(source?.label ?? '').trim();
    if (!label || label === '.' || label === '..' || label.startsWith('.') || label.includes('/') || label.includes(path.sep)) {
      throw new TypeError(`Invalid extra source label: ${JSON.stringify(label)}`);
    }
    if (SKIPPED_DIRECTORIES.has(label) || WORKFLOWS.has(label)) throw new TypeError(`Extra source label is reserved: ${label}`);
    if (seen.has(label)) throw new TypeError(`Duplicate extra source label: ${label}`);
    seen.add(label);
    if (typeof source?.path !== 'string' || !path.isAbsolute(source.path)) {
      throw new TypeError(`Extra source ${label} needs an absolute path`);
    }
    const root = path.resolve(source.path);
    if (primaryRoot) {
      const primary = path.resolve(primaryRoot);
      const inside = (a, b) => {
        const relative = path.relative(b, a);
        return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
      };
      if (inside(root, primary) || inside(primary, root)) {
        throw new TypeError(`Extra source ${label} overlaps the library root`);
      }
    }
    return Object.freeze({ label, root });
  }));
}

function folderNamingStatus(folder, workflow, rootWorkflow = null) {
  if (!workflow || !WORKFLOWS.has(workflow)) return 'unclassified';
  const parts = String(folder).split(path.sep).filter(Boolean);
  const scopedParts = rootWorkflow === workflow
    ? parts
    : parts[0] === workflow ? parts.slice(1) : parts;
  if (scopedParts.length === 0) return 'root';
  const groupingFolder = scopedParts[0];
  if (workflow === '隨手拍') {
    const match = groupingFolder.match(/^(\d{4}) (\d{2})-(\d{2})$/u);
    if (!match) return 'invalid';
    const first = Number(match[2]);
    const second = Number(match[3]);
    return first >= 1 && second <= 12 && second === first + 1 ? 'valid' : 'invalid';
  }
  return /^\d{8}(?:$|[ _-])/u.test(groupingFolder) ? 'valid' : 'invalid';
}

function photosTableSql(tableName = 'photos') {
  return `
    CREATE TABLE ${tableName} (
      root_key TEXT NOT NULL,
      id TEXT NOT NULL,
      capture_group_id TEXT NOT NULL,
      name TEXT NOT NULL,
      stem TEXT NOT NULL,
      folder TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      media_type TEXT NOT NULL CHECK (media_type IN ('raw', 'jpeg', 'video')),
      extension TEXT NOT NULL,
      captured_at TEXT,
      captured_at_camera TEXT,
      capture_offset_seconds INTEGER NOT NULL DEFAULT 0,
      captured_at_source TEXT,
      captured_at_original TEXT,
      capture_timezone TEXT,
      capture_confidence TEXT,
      camera_make TEXT,
      camera_model TEXT,
      lens_model TEXT,
      focal_length REAL,
      focal_length_35mm REAL,
      exposure_time TEXT,
      aperture REAL,
      iso INTEGER,
      gps_latitude REAL,
      gps_longitude REAL,
      duration REAL,
      video_width INTEGER,
      video_height INTEGER,
      video_codec TEXT,
      audio_codec TEXT,
      frame_rate REAL,
      metadata_indexed_at TEXT,
      is_edited INTEGER NOT NULL DEFAULT 0,
      edit_updated_at TEXT,
      seen_generation TEXT NOT NULL,
      PRIMARY KEY (root_key, id),
      UNIQUE (root_key, relative_path)
    );
  `;
}

function migrationAsset(relativePath, fallbackFolder = '') {
  const normalized = normalizedRelative(relativePath);
  const name = path.basename(normalized);
  const extension = path.extname(name).toLowerCase();
  const stem = name.slice(0, -extension.length);
  const folder = path.dirname(normalized) === '.' ? fallbackFolder : path.dirname(normalized);
  return {
    id: mediaId(normalized),
    captureGroupId: captureGroupId(folder, stem),
    name,
    stem,
    folder,
    relativePath: normalized,
    mediaType: EXTENSION_TYPES.get(extension),
    extension,
  };
}

// Library sort orders (besides the default: folder, then newest first). Each
// ends in unique columns so pages never overlap or skip.
const LIBRARY_ORDER = Object.freeze({
  'time-asc': "COALESCE(captured_at, '9999') ASC, name ASC, id",
  'time-desc': "COALESCE(captured_at, '') DESC, name DESC, id",
  name: 'name COLLATE NOCASE ASC, folder ASC, id',
});
export const LIBRARY_SORTS = Object.freeze(['', 'time-desc', 'time-asc', 'name', 'rating']);

function publicAsset(row) {
  return {
    id: row.id,
    captureGroupId: row.capture_group_id,
    name: row.name,
    stem: row.stem,
    folder: row.folder,
    mediaType: row.media_type,
    format: row.extension.slice(1).toUpperCase(),
    capturedAt: row.captured_at,
    capturedAtCamera: row.captured_at_camera ?? row.captured_at,
    captureOffsetSeconds: Number(row.capture_offset_seconds ?? 0),
    capturedAtSource: row.captured_at_source,
    captureTimezone: row.capture_timezone,
    captureConfidence: row.capture_confidence,
    cameraMake: row.camera_make,
    cameraModel: row.camera_model,
    lensModel: row.lens_model,
    focalLength: row.focal_length === null || row.focal_length === undefined
      ? null
      : Number(row.focal_length),
    focalLength35mm: row.focal_length_35mm === null || row.focal_length_35mm === undefined
      ? null
      : Number(row.focal_length_35mm),
    exposureTime: row.exposure_time,
    aperture: row.aperture === null || row.aperture === undefined ? null : Number(row.aperture),
    iso: row.iso === null || row.iso === undefined ? null : Number(row.iso),
    sourceGps: row.gps_latitude === null || row.gps_latitude === undefined
      || row.gps_longitude === null || row.gps_longitude === undefined
      ? null
      : { latitude: Number(row.gps_latitude), longitude: Number(row.gps_longitude) },
    duration: row.duration === null || row.duration === undefined ? null : Number(row.duration),
    videoWidth: row.video_width === null || row.video_width === undefined ? null : Number(row.video_width),
    videoHeight: row.video_height === null || row.video_height === undefined ? null : Number(row.video_height),
    videoCodec: row.video_codec,
    audioCodec: row.audio_codec,
    frameRate: row.frame_rate === null || row.frame_rate === undefined ? null : Number(row.frame_rate),
    relatedCount: Number(row.related_count ?? 1),
    editState: row.media_type === 'raw' ? (Boolean(row.is_edited) ? 'edited' : 'unedited') : 'unsupported',
    editedAt: row.edit_updated_at ?? null,
    hasRaw: row.media_type === 'raw',
    hasJpeg: row.media_type === 'jpeg',
    hasVideo: row.media_type === 'video',
  };
}

// Lightroom's "Show Photos in Subfolders": a parent folder also matches every
// descendant folder. Folder paths are stored relative with `path.sep`.
function folderClause(folder, includeSubfolders) {
  const selected = String(folder);
  if (!includeSubfolders || !selected) return ['folder = ?', [selected]];
  return ['(folder = ? OR folder LIKE ? ESCAPE \'\\\')', [selected, `${selected.replace(/[\\%_]/g, '\\$&')}${path.sep}%`]];
}

function internalAsset(row) {
  if (!row) return null;
  const relativePath = row.relative_path;
  return {
    ...publicAsset(row),
    relativePath,
    raw: row.media_type === 'raw' ? relativePath : null,
    jpeg: row.media_type === 'jpeg' ? relativePath : null,
    video: row.media_type === 'video' ? relativePath : null,
  };
}

// Focal-length buckets for the library filter, named after the usual
// full-frame lens classes and applied to the 35mm-equivalent focal length
// (EXIF FocalLengthIn35mmFormat), so an iPhone main camera (about 26mm) is
// wide and an APS-C 56mm is short tele. Files without that tag fall back to
// the recorded focal length, which is already equivalent on full frame.
// Bounds are [min, max), so 35mm counts as wide and 50mm as normal.
export const FOCAL_RANGES = Object.freeze([
  { id: 'ultra-wide', label: '超廣角（≤20mm）', min: 0, max: 20.5 },
  { id: 'wide', label: '廣角（21–35mm）', min: 20.5, max: 35.5 },
  { id: 'normal', label: '標準（36–60mm）', min: 35.5, max: 60.5 },
  { id: 'portrait', label: '中望遠（61–105mm）', min: 60.5, max: 105.5 },
  { id: 'telephoto', label: '望遠（106–200mm）', min: 105.5, max: 200.5 },
  { id: 'super-telephoto', label: '超望遠（>200mm）', min: 200.5, max: null },
].map((range) => Object.freeze(range)));
const FOCAL_UNKNOWN = Object.freeze({ id: 'unknown', label: '焦段未知' });
const EQUIVALENT_FOCAL = 'COALESCE(focal_length_35mm, focal_length)';
const FOCAL_BUCKET_CASE = `CASE ${FOCAL_RANGES.map((range) => (
  `WHEN ${EQUIVALENT_FOCAL} >= ${range.min}${range.max === null ? '' : ` AND ${EQUIVALENT_FOCAL} < ${range.max}`} THEN '${range.id}'`
)).join(' ')} ELSE 'unknown' END`;

function focalRangeClause(value) {
  const id = String(value);
  if (id === FOCAL_UNKNOWN.id) return [`(${EQUIVALENT_FOCAL} IS NULL OR ${EQUIVALENT_FOCAL} < 0) AND media_type <> 'video'`, []];
  const range = FOCAL_RANGES.find((item) => item.id === id);
  if (!range) throw new TypeError(`Unknown focal range: ${id}`);
  return range.max === null
    ? [`${EQUIVALENT_FOCAL} >= ?`, [range.min]]
    : [`${EQUIVALENT_FOCAL} >= ? AND ${EQUIVALENT_FOCAL} < ?`, [range.min, range.max]];
}

// captured_at shown everywhere = the camera's time + the photo's correction.
const SHIFTED_CAPTURE = `CASE WHEN {at} IS NULL THEN NULL WHEN capture_offset_seconds = 0 THEN {at}
  ELSE strftime('%Y-%m-%dT%H:%M:%fZ', {at}, capture_offset_seconds || ' seconds') END`;

export class Catalog {
  constructor(root, {
    maxFiles = 5000, maxDepth = 8, databasePath = ':memory:',
    removalGuard = { minimumIndexed: 20, maximumFraction: 0.5 },
    extraSources = [],
    probeSource = (sourceRoot) => libraryStatus(sourceRoot),
  } = {}) {
    this.root = path.resolve(root);
    this.extraSources = normalizeExtraSources(extraSources, this.root);
    this.extraSourceByLabel = new Map(this.extraSources.map((source) => [source.label, source]));
    this.extraLabels = new Set(this.extraSourceByLabel.keys());
    this.probeSource = probeSource;
    this.rootWorkflow = workflowForRoot(this.root);
    this.rootKey = catalogRootKey(this.root);
    this.maxFiles = maxFiles;
    this.maxDepth = maxDepth;
    this.removalGuard = removalGuard;
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS catalogs (
        root_key TEXT PRIMARY KEY,
        root_path TEXT NOT NULL,
        generation TEXT,
        scan_started TEXT,
        last_scan TEXT,
        scan_complete INTEGER NOT NULL DEFAULT 0,
        inspected_files INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE TABLE IF NOT EXISTS scan_queue (
        root_key TEXT NOT NULL,
        generation TEXT NOT NULL,
        relative_dir TEXT NOT NULL,
        depth INTEGER NOT NULL,
        after_name TEXT,
        PRIMARY KEY (root_key, generation, relative_dir)
      );
      CREATE TABLE IF NOT EXISTS media_id_migrations (
        root_key TEXT NOT NULL,
        old_id TEXT NOT NULL,
        new_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (root_key, old_id)
      );
      CREATE TABLE IF NOT EXISTS catalog_schema (
        root_key TEXT PRIMARY KEY,
        metadata_version INTEGER NOT NULL
      );
    `);
    const catalogColumns = new Set(this.db.prepare('PRAGMA table_info(catalogs)').all().map((column) => column.name));
    for (const name of ['held_removals', 'held_seen', 'held_at']) {
      if (!catalogColumns.has(name)) this.db.exec(`ALTER TABLE catalogs ADD COLUMN ${name} ${name === 'held_at' ? 'TEXT' : 'INTEGER'}`);
    }
    // Extra sources that were offline when the current generation started
    // (JSON list of labels); their rows were kept as they were.
    if (!catalogColumns.has('offline_sources')) this.db.exec('ALTER TABLE catalogs ADD COLUMN offline_sources TEXT');
    this.migrateLegacyPhotos();
    const photoColumns = new Set(this.db.prepare('PRAGMA table_info(photos)').all().map((column) => column.name));
    const metadataColumns = [
      ['camera_make', 'TEXT'], ['camera_model', 'TEXT'], ['lens_model', 'TEXT'],
      ['focal_length', 'REAL'], ['focal_length_35mm', 'REAL'], ['exposure_time', 'TEXT'], ['aperture', 'REAL'],
      ['iso', 'INTEGER'], ['gps_latitude', 'REAL'], ['gps_longitude', 'REAL'],
      ['duration', 'REAL'], ['video_width', 'INTEGER'], ['video_height', 'INTEGER'],
      ['video_codec', 'TEXT'], ['audio_codec', 'TEXT'], ['frame_rate', 'REAL'],
      ['metadata_indexed_at', 'TEXT'], ['is_edited', 'INTEGER NOT NULL DEFAULT 0'],
      ['edit_updated_at', 'TEXT'], ['captured_at_camera', 'TEXT'],
      ['capture_offset_seconds', 'INTEGER NOT NULL DEFAULT 0'],
    ];
    for (const [name, type] of metadataColumns) {
      if (!photoColumns.has(name)) this.db.exec(`ALTER TABLE photos ADD COLUMN ${name} ${type}`);
    }
    // Before time corrections existed, captured_at was the camera's own time.
    if (!photoColumns.has('captured_at_camera')) {
      this.db.exec('UPDATE photos SET captured_at_camera = captured_at WHERE captured_at IS NOT NULL');
    }
    const metadataVersion = Number(this.db.prepare(`
      SELECT metadata_version FROM catalog_schema WHERE root_key = ?
    `).get(this.rootKey)?.metadata_version ?? 0);
    if (metadataVersion < 4) {
      // v3 re-read everything; v4 only needs photos again for the
      // 35mm-equivalent focal length (videos have none).
      this.db.prepare(`UPDATE photos SET metadata_indexed_at = NULL WHERE root_key = ?${metadataVersion < 3 ? '' : " AND media_type <> 'video'"}`).run(this.rootKey);
      this.db.prepare(`
        INSERT INTO catalog_schema (root_key, metadata_version) VALUES (?, 4)
        ON CONFLICT(root_key) DO UPDATE SET metadata_version = excluded.metadata_version
      `).run(this.rootKey);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS photos_root_sort
        ON photos(root_key, folder DESC, captured_at DESC, name DESC, id);
      CREATE INDEX IF NOT EXISTS photos_capture_group
        ON photos(root_key, capture_group_id);
      CREATE INDEX IF NOT EXISTS photos_media_type
        ON photos(root_key, media_type, folder);
      CREATE INDEX IF NOT EXISTS photos_edit_state
        ON photos(root_key, media_type, is_edited, folder);
    `);
    const completed = this.db.prepare(
      'SELECT last_scan FROM catalogs WHERE root_key = ?',
    ).get(this.rootKey)?.last_scan;
    this._cacheValidationEpoch = Number.isFinite(Date.parse(completed)) ? Date.parse(completed) : 0;
  }

  get cacheValidationEpoch() {
    return this._cacheValidationEpoch;
  }

  migrateLegacyPhotos() {
    const table = this.db.prepare(`
      SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'photos'
    `).get();
    if (!table) {
      this.db.exec(photosTableSql());
      return;
    }
    const columns = new Set(this.db.prepare('PRAGMA table_info(photos)').all().map((column) => column.name));
    if (columns.has('relative_path') && columns.has('media_type')) return;

    const legacyRows = this.db.prepare('SELECT * FROM photos').all();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(photosTableSql('photos_v2'));
      const insert = this.db.prepare(`
        INSERT OR IGNORE INTO photos_v2
          (root_key, id, capture_group_id, name, stem, folder, relative_path,
           media_type, extension, seen_generation)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const recordMigration = this.db.prepare(`
        INSERT OR REPLACE INTO media_id_migrations
          (root_key, old_id, new_id, created_at)
        VALUES (?, ?, ?, ?)
      `);
      const now = new Date().toISOString();
      for (const row of legacyRows) {
        const assets = [row.raw, row.jpeg].filter(Boolean).map((relativePath) => (
          migrationAsset(relativePath, row.folder)
        ));
        for (const asset of assets) {
          insert.run(
            row.root_key, asset.id, asset.captureGroupId, asset.name, asset.stem,
            asset.folder, asset.relativePath, asset.mediaType, asset.extension, row.seen_generation,
          );
        }
        const preferred = assets.find((asset) => asset.mediaType === 'raw') ?? assets[0];
        if (preferred) recordMigration.run(row.root_key, row.id, preferred.id, now);
      }
      this.db.exec('DROP TABLE photos; ALTER TABLE photos_v2 RENAME TO photos; COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recipeIdMigrations() {
    return this.db.prepare(`
      SELECT old_id AS oldId, new_id AS newId
      FROM media_id_migrations WHERE root_key = ? ORDER BY old_id
    `).all(this.rootKey);
  }

  get state() {
    const metadata = this.db.prepare(`
      SELECT generation, scan_started, last_scan, scan_complete, inspected_files, last_error,
             held_removals, held_seen, held_at, offline_sources
      FROM catalogs WHERE root_key = ?
    `).get(this.rootKey);
    const counts = this.db.prepare(`
      SELECT COUNT(*) AS count,
             SUM(CASE WHEN metadata_indexed_at IS NOT NULL THEN 1 ELSE 0 END) AS metadata_indexed
      FROM photos WHERE root_key = ?
    `).get(this.rootKey);
    return {
      count: Number(counts.count),
      metadataIndexed: Number(counts.metadata_indexed ?? 0),
      metadataPending: Number(counts.count) - Number(counts.metadata_indexed ?? 0),
      generation: metadata?.generation ?? null,
      scanStarted: metadata?.scan_started ?? null,
      lastScan: metadata?.last_scan ?? null,
      complete: Boolean(metadata?.scan_complete),
      inspectedFiles: Number(metadata?.inspected_files ?? 0),
      error: metadata?.last_error ?? null,
      removalHold: metadata?.held_at ? {
        removed: Number(metadata.held_removals),
        seen: Number(metadata.held_seen),
        heldAt: metadata.held_at,
      } : null,
      offlineSources: parseLabelList(metadata?.offline_sources).filter((label) => this.extraLabels.has(label)),
    };
  }

  // Every folder photos are read from: the library root, then extra sources.
  get roots() {
    return [this.root, ...this.extraSources.map((source) => source.root)];
  }

  // The source a catalog-relative path belongs to (null label = library root).
  sourceFor(relativePath) {
    const [top = ''] = normalizedRelative(String(relativePath ?? '')).split('/');
    const extra = this.extraSourceByLabel.get(top);
    return extra ? { label: extra.label, root: extra.root } : { label: null, root: this.root };
  }

  resolveRelative(relativePath) {
    if (typeof relativePath !== 'string' || path.isAbsolute(relativePath)) {
      throw new Error('Only relative paths are accepted');
    }
    const parts = normalizedRelative(relativePath).split('/').filter((part) => part && part !== '.');
    const extra = this.extraSourceByLabel.get(parts[0]);
    if (!extra) return resolveInside(this.root, relativePath);
    return resolveInside(extra.root, parts.slice(1).join(path.sep));
  }

  async probeExtraSources() {
    return Promise.all(this.extraSources.map(async (source) => {
      const status = await this.probeSource(source.root);
      return { label: source.label, online: Boolean(status?.online), error: status?.error ?? null };
    }));
  }

  startScan(extraStatuses = []) {
    const onlineLabels = extraStatuses.filter((status) => status.online).map((status) => status.label);
    const offlineLabels = this.extraSources
      .map((source) => source.label)
      .filter((label) => !onlineLabels.includes(label));
    const generation = `${Date.now()}-${randomUUID()}`;
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM scan_queue WHERE root_key = ?').run(this.rootKey);
      this.db.prepare(`
        INSERT INTO catalogs (root_key, root_path, generation, scan_started, scan_complete, inspected_files, last_error)
        VALUES (?, ?, ?, ?, 0, 0, NULL)
        ON CONFLICT(root_key) DO UPDATE SET
          root_path = excluded.root_path,
          generation = excluded.generation,
          scan_started = excluded.scan_started,
          scan_complete = 0,
          inspected_files = 0,
          last_error = NULL,
          held_removals = NULL,
          held_seen = NULL,
          held_at = NULL
      `).run(this.rootKey, this.root, generation, now);
      this.db.prepare('UPDATE catalogs SET offline_sources = ? WHERE root_key = ?')
        .run(offlineLabels.length ? JSON.stringify(offlineLabels) : null, this.rootKey);
      this.db.prepare(`
        INSERT INTO scan_queue (root_key, generation, relative_dir, depth, after_name)
        VALUES (?, ?, '', 0, NULL)
      `).run(this.rootKey, generation);
      const enqueue = this.db.prepare(`
        INSERT INTO scan_queue (root_key, generation, relative_dir, depth, after_name)
        VALUES (?, ?, ?, 1, NULL)
      `);
      for (const label of onlineLabels) enqueue.run(this.rootKey, generation, label);
      // An offline source keeps its index untouched until it can be read again.
      const keep = this.db.prepare(`
        UPDATE photos SET seen_generation = ?
        WHERE root_key = ? AND (folder = ? OR substr(folder, 1, ?) = ?)
      `);
      for (const label of offlineLabels) {
        const prefix = `${label}${path.sep}`;
        keep.run(generation, this.rootKey, label, prefix.length, prefix);
      }
      this.db.exec('COMMIT');
      return generation;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  upsertAsset(generation, relativeDirectory, entryName, extension) {
    const mediaType = EXTENSION_TYPES.get(extension);
    if (!mediaType) return;
    const stem = entryName.slice(0, -extension.length);
    const relativePath = normalizedRelative(path.join(relativeDirectory, entryName));
    this.db.prepare(`
      INSERT INTO photos
        (root_key, id, capture_group_id, name, stem, folder, relative_path,
         media_type, extension, seen_generation)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(root_key, id) DO UPDATE SET
        capture_group_id = excluded.capture_group_id,
        name = excluded.name,
        stem = excluded.stem,
        folder = excluded.folder,
        relative_path = excluded.relative_path,
        media_type = excluded.media_type,
        extension = excluded.extension,
        seen_generation = excluded.seen_generation
    `).run(
      this.rootKey, mediaId(relativePath), captureGroupId(relativeDirectory, stem),
      entryName, stem, relativeDirectory, relativePath, mediaType, extension, generation,
    );
  }

  async scanBatch({ restart = false } = {}) {
    try {
      await stat(this.root);
    } catch (error) {
      this.db.prepare('UPDATE catalogs SET last_error = ? WHERE root_key = ?').run(error.message, this.rootKey);
      throw error;
    }
    let current = this.state;
    let generation = current.generation;
    if (restart || !generation || current.complete) generation = this.startScan(await this.probeExtraSources());

    let processedFiles = 0;
    try {
      while (processedFiles < this.maxFiles) {
        const queued = this.db.prepare(`
          SELECT relative_dir, depth, after_name
          FROM scan_queue
          WHERE root_key = ? AND generation = ?
          ORDER BY depth, relative_dir
          LIMIT 1
        `).get(this.rootKey, generation);
        if (!queued) break;

        const absoluteDirectory = this.resolveRelative(queued.relative_dir);
        const entries = await readdir(absoluteDirectory, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        let startIndex = 0;
        if (queued.after_name !== null) {
          const previousIndex = entries.findIndex((entry) => entry.name === queued.after_name);
          if (previousIndex >= 0) startIndex = previousIndex + 1;
        }

        const hasClipDirectory = entries.some((entry) => entry.name === 'CLIP' && entry.isDirectory());
        let directoryComplete = true;
        for (let index = startIndex; index < entries.length; index += 1) {
          const entry = entries[index];
          this.db.prepare(`
            UPDATE scan_queue SET after_name = ?
            WHERE root_key = ? AND generation = ? AND relative_dir = ?
          `).run(entry.name, this.rootKey, generation, queued.relative_dir);

          if (entry.isSymbolicLink() || entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue;
          // A real top-level folder named like an extra source would share its IDs.
          if (queued.relative_dir === '' && this.extraLabels.has(entry.name)) continue;
          if (hasClipDirectory && entry.isDirectory() && CLIP_SIBLING_DIRECTORIES.has(entry.name)) continue;
          const relativePath = path.join(queued.relative_dir, entry.name);
          if (entry.isDirectory()) {
            if (queued.depth < this.maxDepth) {
              this.db.prepare(`
                INSERT OR IGNORE INTO scan_queue (root_key, generation, relative_dir, depth, after_name)
                VALUES (?, ?, ?, ?, NULL)
              `).run(this.rootKey, generation, relativePath, queued.depth + 1);
            }
            continue;
          }
          if (!entry.isFile()) continue;

          processedFiles += 1;
          const extension = path.extname(entry.name).toLowerCase();
          if (EXTENSION_TYPES.has(extension)) {
            this.upsertAsset(generation, queued.relative_dir, entry.name, extension);
          }
          if (processedFiles >= this.maxFiles && index < entries.length - 1) {
            directoryComplete = false;
            break;
          }
        }

        if (directoryComplete) {
          this.db.prepare(`
            DELETE FROM scan_queue WHERE root_key = ? AND generation = ? AND relative_dir = ?
          `).run(this.rootKey, generation, queued.relative_dir);
        }
      }

      this.db.prepare(`
        UPDATE catalogs
        SET inspected_files = inspected_files + ?, last_error = NULL
        WHERE root_key = ?
      `).run(processedFiles, this.rootKey);

      const pending = this.db.prepare(`
        SELECT COUNT(*) AS count FROM scan_queue WHERE root_key = ? AND generation = ?
      `).get(this.rootKey, generation);
      if (Number(pending.count) === 0) {
        const hold = this.removalHoldFor(generation);
        if (hold) {
          this.db.prepare(`
            UPDATE catalogs SET held_removals = ?, held_seen = ?, held_at = COALESCE(held_at, ?), last_error = ?
            WHERE root_key = ?
          `).run(hold.removed, hold.seen, new Date().toISOString(), hold.message, this.rootKey);
        } else {
          this.completeGeneration(generation);
        }
      }
      return this.state;
    } catch (error) {
      this.db.prepare('UPDATE catalogs SET last_error = ? WHERE root_key = ?').run(error.message, this.rootKey);
      throw error;
    }
  }

  // A scan of an empty or wrong mount point (e.g. `/Volumes/...` left behind
  // after a reboot before SMB reconnects) must not wipe the index. Large
  // disappearances are held until someone confirms them.
  removalHoldFor(generation) {
    if (!this.removalGuard) return null;
    const rows = this.db.prepare(`
      SELECT folder, COUNT(*) AS total, SUM(CASE WHEN seen_generation = ? THEN 1 ELSE 0 END) AS seen
      FROM photos WHERE root_key = ? GROUP BY folder
    `).all(generation, this.rootKey);
    // Judge each source on its own: an empty mount of one source must not be
    // hidden by the other's photos.
    const groups = new Map();
    for (const row of rows) {
      const label = this.sourceFor(row.folder).label ?? '';
      const group = groups.get(label) ?? { total: 0, seen: 0 };
      group.total += Number(row.total);
      group.seen += Number(row.seen ?? 0);
      groups.set(label, group);
    }
    const { minimumIndexed, maximumFraction } = this.removalGuard;
    let removed = 0;
    let seen = 0;
    let total = 0;
    const suspiciousLabels = [];
    for (const [label, group] of groups) {
      const groupRemoved = group.total - group.seen;
      removed += groupRemoved;
      total += group.total;
      if (groupRemoved === 0) continue;
      if (group.seen === 0 || (group.total >= minimumIndexed && groupRemoved / group.total > maximumFraction)) {
        suspiciousLabels.push(label);
        seen += group.seen;
      }
    }
    if (removed === 0 || suspiciousLabels.length === 0) return null;
    const names = suspiciousLabels.map((label) => label || path.basename(this.root) || '相片來源').join('、');
    return {
      removed,
      seen,
      message: `疑似來源未正確掛載（${names}）：本次只找到 ${seen.toLocaleString()} 筆，將移除 ${removed.toLocaleString()}／${total.toLocaleString()} 筆既有索引；已保留舊索引，確認來源無誤後才套用。`,
    };
  }

  completeGeneration(generation) {
    const completedAt = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM photos WHERE root_key = ? AND seen_generation <> ?').run(this.rootKey, generation);
      this.db.prepare(`
        UPDATE catalogs
        SET scan_complete = 1, last_scan = ?, last_error = NULL, held_removals = NULL, held_seen = NULL, held_at = NULL
        WHERE root_key = ?
      `).run(completedAt, this.rootKey);
      this.db.exec('COMMIT');
      this._cacheValidationEpoch = Date.parse(completedAt);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  confirmHeldRemovals(generation) {
    const state = this.state;
    if (!state.removalHold || state.generation !== generation) return false;
    this.completeGeneration(generation);
    return true;
  }

  async refresh() {
    let state = await this.scanBatch({ restart: true });
    while (!state.complete && !state.removalHold) state = await this.scanBatch();
    return this.list({ limit: 10000 }).photos;
  }

  pendingMetadata(limit = 100) {
    const safeLimit = clampInteger(limit, 100, 1, 500);
    return this.db.prepare(`
      SELECT p.*, 1 AS related_count
      FROM photos p
      WHERE root_key = ? AND metadata_indexed_at IS NULL
      -- Match the library's newest-folder-first browsing order so a newly
      -- imported shoot gets useful camera/lens metadata before older backlog.
      ORDER BY folder DESC, name DESC, id LIMIT ?
    `).all(this.rootKey, safeLimit).map(internalAsset);
  }

  // Sets each photo's capture time correction (seconds; 0 clears it) and
  // recomputes captured_at from the camera's own time.
  setCaptureOffsets(offsets) {
    const update = this.db.prepare(`
      UPDATE photos SET capture_offset_seconds = ?,
        captured_at = CASE WHEN captured_at_camera IS NULL THEN captured_at WHEN ? = 0 THEN captured_at_camera
          ELSE strftime('%Y-%m-%dT%H:%M:%fZ', captured_at_camera, ? || ' seconds') END
      WHERE root_key = ? AND id = ? AND capture_offset_seconds <> ?
    `);
    let changed = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [id, raw] of offsets) {
        const seconds = Math.trunc(Number(raw) || 0);
        changed += Number(update.run(seconds, seconds, seconds, this.rootKey, id, seconds).changes);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return changed;
  }

  // Makes the catalog match the correction store: every listed photo gets its
  // offset, every other photo none. Returns how many rows changed.
  syncCaptureOffsets(offsets) {
    const wanted = new Map(offsets);
    for (const row of this.db.prepare(`
      SELECT id FROM photos WHERE root_key = ? AND capture_offset_seconds <> 0
    `).all(this.rootKey)) {
      if (!wanted.has(row.id)) wanted.set(row.id, 0);
    }
    return this.setCaptureOffsets(wanted);
  }

  // Photos a time correction may apply to: same camera model, with a capture
  // time, either in one folder or among the given ids.
  timeCorrectionCandidates({ folder = null, mediaIds = null } = {}) {
    let rows;
    if (mediaIds) {
      rows = [];
      const ids = [...new Set(mediaIds.map(String))];
      for (let start = 0; start < ids.length; start += 500) {
        const slice = ids.slice(start, start + 500);
        rows.push(...this.db.prepare(`
          SELECT id, camera_model, captured_at, captured_at_camera, capture_offset_seconds, capture_timezone, media_type
          FROM photos WHERE root_key = ? AND id IN (${slice.map(() => '?').join(',')})
        `).all(this.rootKey, ...slice));
      }
    } else {
      rows = this.db.prepare(`
        SELECT id, camera_model, captured_at, captured_at_camera, capture_offset_seconds, capture_timezone, media_type
        FROM photos WHERE root_key = ? AND folder = ?
      `).all(this.rootKey, String(folder ?? ''));
    }
    return rows.map((row) => ({
      id: row.id,
      cameraModel: row.camera_model,
      capturedAt: row.captured_at,
      capturedAtCamera: row.captured_at_camera ?? row.captured_at,
      captureOffsetSeconds: Number(row.capture_offset_seconds ?? 0),
      captureTimezone: row.capture_timezone,
      mediaType: row.media_type,
    }));
  }

  recordCaptureMetadata(id, capture = {}) {
    const result = this.db.prepare(`
      UPDATE photos
      SET captured_at_camera = ?,
          captured_at = ${SHIFTED_CAPTURE.replaceAll('{at}', '?')},
          captured_at_source = ?, captured_at_original = ?,
          capture_timezone = ?, capture_confidence = ?, camera_make = ?, camera_model = ?,
          lens_model = ?, focal_length = ?, focal_length_35mm = ?, exposure_time = ?, aperture = ?, iso = ?,
          gps_latitude = ?, gps_longitude = ?, duration = ?, video_width = ?, video_height = ?,
          video_codec = ?, audio_codec = ?, frame_rate = ?,
          metadata_indexed_at = ?
      WHERE root_key = ? AND id = ?
    `).run(
      capture.capturedAt ?? null,
      // SHIFTED_CAPTURE names the instant three times.
      capture.capturedAt ?? null, capture.capturedAt ?? null, capture.capturedAt ?? null,
      capture.source ?? null,
      capture.original ?? null,
      capture.timezone ?? null,
      capture.confidence ?? 'missing',
      capture.cameraMake ?? null,
      capture.cameraModel ?? null,
      capture.lensModel ?? null,
      Number.isFinite(Number(capture.focalLength)) ? Number(capture.focalLength) : null,
      Number(capture.focalLength35mm) > 0 ? Number(capture.focalLength35mm) : null,
      capture.exposureTime ?? null,
      Number.isFinite(Number(capture.aperture)) ? Number(capture.aperture) : null,
      Number.isFinite(Number(capture.iso)) ? Math.round(Number(capture.iso)) : null,
      Number.isFinite(Number(capture.gpsLatitude)) ? Number(capture.gpsLatitude) : null,
      Number.isFinite(Number(capture.gpsLongitude)) ? Number(capture.gpsLongitude) : null,
      Number.isFinite(Number(capture.duration)) ? Number(capture.duration) : null,
      Number.isFinite(Number(capture.videoWidth)) ? Math.round(Number(capture.videoWidth)) : null,
      Number.isFinite(Number(capture.videoHeight)) ? Math.round(Number(capture.videoHeight)) : null,
      capture.videoCodec ?? null,
      capture.audioCodec ?? null,
      Number.isFinite(Number(capture.frameRate)) ? Number(capture.frameRate) : null,
      new Date().toISOString(),
      this.rootKey,
      id,
    );
    return Number(result.changes) === 1;
  }

  setEditState(id, { isEdited = false, updatedAt = null } = {}) {
    const result = this.db.prepare(`
      UPDATE photos SET is_edited = ?, edit_updated_at = ?
      WHERE root_key = ? AND id = ? AND media_type = 'raw'
    `).run(isEdited ? 1 : 0, updatedAt, this.rootKey, String(id));
    return Number(result.changes) === 1;
  }

  syncEditStates(states = []) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const update = this.db.prepare(`
        UPDATE photos SET is_edited = ?, edit_updated_at = ?
        WHERE root_key = ? AND id = ? AND media_type = 'raw'
      `);
      let changed = 0;
      for (const state of states) {
        changed += Number(update.run(
          state.isEdited ? 1 : 0,
          state.updatedAt ?? null,
          this.rootKey,
          String(state.photoId ?? ''),
        ).changes);
      }
      this.db.exec('COMMIT');
      return changed;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // WHERE clauses shared by the photo list, the facet counts and the folder
  // counts, so every count shown next to a filter is the intersection of all
  // the other active filters. `skip` names dimensions to leave out (a facet
  // never filters by itself, folder counts ignore the folder choice).
  scopeClauses({
    query = '', mediaType = '', format = '', cameraModel = '', focalRange = '', folder = '', folders = [], includeSubfolders = false, workflow = '', capturedFrom = '', capturedTo = '', capturedRanges = [], mediaIds = null, excludeIds = [],
  } = {}, skip = new Set()) {
    const trimmedQuery = String(query).trim();
    const normalizedType = String(mediaType).toLowerCase();
    const parameters = [];
    const clauses = [];
    if (Array.isArray(mediaIds)) {
      if (mediaIds.length === 0) return { empty: true, clauses, parameters };
      if (mediaIds.length > 20_000) throw new RangeError('Marker filter result is too large');
      clauses.push(`id IN (${mediaIds.map(() => '?').join(',')})`);
      parameters.push(...mediaIds);
    }
    if (Array.isArray(excludeIds) && excludeIds.length > 0) {
      if (excludeIds.length > 20_000) throw new RangeError('Hidden media list is too large');
      clauses.push(`id NOT IN (${excludeIds.map(() => '?').join(',')})`);
      parameters.push(...excludeIds);
    }
    if (trimmedQuery) {
      clauses.push('(name LIKE ? ESCAPE \'\\\' OR folder LIKE ? ESCAPE \'\\\')');
      const pattern = `%${trimmedQuery.replace(/[\\%_]/g, '\\$&')}%`;
      parameters.push(pattern, pattern);
    }
    if (['raw', 'jpeg', 'video'].includes(normalizedType)) {
      clauses.push('media_type = ?');
      parameters.push(normalizedType);
    }
    const normalizedFormat = `.${String(format).toLowerCase().replace(/^\./u, '')}`;
    if (!skip.has('format') && EXTENSION_TYPES.has(normalizedFormat)) {
      clauses.push('extension = ?');
      parameters.push(normalizedFormat);
    }
    if (!skip.has('camera') && cameraModel) {
      clauses.push('camera_model = ?');
      parameters.push(String(cameraModel));
    }
    if (!skip.has('focal') && focalRange) {
      const [clause, values] = focalRangeClause(focalRange);
      clauses.push(clause);
      parameters.push(...values);
    }
    const pickedFolders = [...new Set((Array.isArray(folders) ? folders : []).map(String))];
    if (pickedFolders.length > 200) throw new TypeError('At most 200 folders can be combined');
    if (skip.has('folder')) {
      // Folder counts: the tree is already narrowed to the workflow client-side.
    } else if (pickedFolders.length) {
      const parts = pickedFolders.map((item) => folderClause(item, includeSubfolders));
      clauses.push(`(${parts.map(([clause]) => clause).join(' OR ')})`);
      for (const [, values] of parts) parameters.push(...values);
    } else if (folder) {
      const [clause, values] = folderClause(folder, includeSubfolders);
      clauses.push(clause);
      parameters.push(...values);
    } else if (WORKFLOWS.has(String(workflow)) && String(workflow) === this.rootWorkflow) {
      // A dedicated workflow root (notably the mounted `Event ` directory) stores
      // its date folders directly, so every relative path belongs to that workflow
      // (except the extra sources mounted beside it).
      for (const label of this.extraLabels) {
        clauses.push('NOT (folder = ? OR substr(folder, 1, ?) = ?)');
        parameters.push(label, label.length + 1, `${label}${path.sep}`);
      }
    } else if (WORKFLOWS.has(String(workflow)) || this.extraLabels.has(String(workflow))) {
      const selectedWorkflow = String(workflow);
      clauses.push('(folder = ? OR folder LIKE ? ESCAPE \'\\\')');
      parameters.push(selectedWorkflow, `${selectedWorkflow.replace(/[\\%_]/g, '\\$&')}${path.sep}%`);
    }
    if (!skip.has('time')) {
      if (capturedFrom && !Number.isNaN(Date.parse(capturedFrom))) {
        clauses.push('captured_at >= ?');
        parameters.push(new Date(capturedFrom).toISOString());
      }
      if (capturedTo && !Number.isNaN(Date.parse(capturedTo))) {
        clauses.push('captured_at < ?');
        parameters.push(new Date(capturedTo).toISOString());
      }
      // Several picked time slices are OR-ed; each range is [from, to).
      const ranges = (Array.isArray(capturedRanges) ? capturedRanges : [])
        .filter((range) => !Number.isNaN(Date.parse(range?.from)) && !Number.isNaN(Date.parse(range?.to)));
      if (ranges.length > 96) throw new TypeError('At most 96 time ranges can be combined');
      if (ranges.length) {
        clauses.push(`(${ranges.map(() => '(captured_at >= ? AND captured_at < ?)').join(' OR ')})`);
        for (const range of ranges) {
          parameters.push(new Date(range.from).toISOString(), new Date(range.to).toISOString());
        }
      }
    }
    return { empty: false, clauses, parameters };
  }

  /** Photo captures (a RAW and its JPEG twin count once), videos excluded. */
  countPhotoCaptures() {
    return Number(this.db.prepare(`
      SELECT COUNT(DISTINCT capture_group_id) AS count FROM photos WHERE root_key = ? AND media_type != 'video'
    `).get(this.rootKey).count);
  }

  list(options = {}) {
    const {
      offset = 0, limit = 120, folder = '', folders = [], includeSubfolders = false, editState = '', sort = '',
    } = options;
    const safeOffset = clampInteger(offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const safeLimit = clampInteger(limit, 120, 1, 10000);
    const scope = this.scopeClauses(options);
    if (scope.empty) return { photos: [], total: 0, offset: safeOffset, limit: safeLimit, hasMore: false };
    const parameters = [this.rootKey, ...scope.parameters];
    const clauses = scope.clauses;
    const normalizedEditState = String(editState).toLowerCase();
    if (normalizedEditState && !['edited', 'unedited'].includes(normalizedEditState)) {
      throw new TypeError('editState must be edited or unedited');
    }
    const baseFilter = clauses.length ? ` AND ${clauses.join(' AND ')}` : '';
    const stateCounts = this.db.prepare(`
      SELECT
        SUM(CASE WHEN media_type = 'raw' THEN 1 ELSE 0 END) AS editable,
        SUM(CASE WHEN media_type = 'raw' AND is_edited = 1 THEN 1 ELSE 0 END) AS edited,
        SUM(CASE WHEN media_type = 'raw' AND is_edited = 0 THEN 1 ELSE 0 END) AS unedited
      FROM photos WHERE root_key = ?${baseFilter}
    `).get(...parameters);
    if (normalizedEditState === 'edited') clauses.push("media_type = 'raw' AND is_edited = 1");
    if (normalizedEditState === 'unedited') clauses.push("media_type = 'raw' AND is_edited = 0");
    const filter = clauses.length ? ` AND ${clauses.join(' AND ')}` : '';

    const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM photos WHERE root_key = ?${filter}`).get(...parameters);
    const rows = this.db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM photos related
         WHERE related.root_key = p.root_key AND related.capture_group_id = p.capture_group_id) AS related_count
      FROM photos p
      WHERE root_key = ?${filter}
      ORDER BY ${LIBRARY_ORDER[sort] ?? `${(folder || folders.length) && includeSubfolders ? '' : 'folder DESC, '}COALESCE(captured_at, '') DESC, name DESC, id`}
      LIMIT ? OFFSET ?
    `).all(...parameters, safeLimit, safeOffset);
    const photos = rows.map(publicAsset);
    return {
      photos,
      total: Number(count),
      offset: safeOffset,
      limit: safeLimit,
      hasMore: safeOffset + photos.length < Number(count),
      editCounts: {
        editable: Number(stateCounts.editable ?? 0),
        edited: Number(stateCounts.edited ?? 0),
        unedited: Number(stateCounts.unedited ?? 0),
      },
    };
  }

  // Every item of a filtered scope with what the rating sort needs (the
  // ratings live in the marker store, so that order is made by the server).
  orderingRows(options = {}) {
    const scope = this.scopeClauses(options);
    if (scope.empty) return [];
    const clauses = [...scope.clauses];
    const editState = String(options.editState ?? '').toLowerCase();
    if (editState === 'edited') clauses.push("media_type = 'raw' AND is_edited = 1");
    if (editState === 'unedited') clauses.push("media_type = 'raw' AND is_edited = 0");
    const where = clauses.length ? ` AND ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT id, captured_at, name FROM photos WHERE root_key = ?${where}`)
      .all(this.rootKey, ...scope.parameters)
      .map((row) => ({ id: row.id, capturedAt: row.captured_at, name: row.name }));
  }

  // Every still photo in a scope, lightly: the pool a random draw picks from.
  memoryCandidates(options = {}) {
    const scope = this.scopeClauses(options);
    if (scope.empty) return [];
    const where = scope.clauses.length ? ` AND ${scope.clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT id, captured_at, capture_timezone, capture_group_id, is_edited FROM photos
      WHERE root_key = ? AND media_type <> 'video'${where}
      LIMIT 50000
    `).all(this.rootKey, ...scope.parameters).map((row) => ({
      id: row.id,
      capturedAt: row.captured_at,
      captureTimezone: row.capture_timezone,
      captureGroupId: row.capture_group_id,
      isEdited: Number(row.is_edited) === 1,
    }));
  }

  folders(filters = null) {
    // With filters, counts become "how many match everything except the folder
    // choice"; folders with no matches stay in the tree with a zero count.
    let filtered = null;
    if (filters) {
      const scope = this.scopeClauses(filters, new Set(['folder', 'time']));
      filtered = new Map();
      if (!scope.empty) {
        const where = scope.clauses.length ? ` AND ${scope.clauses.join(' AND ')}` : '';
        for (const row of this.db.prepare(`
          SELECT folder, COUNT(*) AS count,
                 SUM(CASE WHEN media_type = 'raw' THEN 1 ELSE 0 END) AS editable,
                 SUM(CASE WHEN media_type = 'raw' AND is_edited = 1 THEN 1 ELSE 0 END) AS edited,
                 SUM(CASE WHEN media_type = 'raw' AND is_edited = 0 THEN 1 ELSE 0 END) AS unedited
          FROM photos WHERE root_key = ?${where} GROUP BY folder
        `).all(this.rootKey, ...scope.parameters)) filtered.set(row.folder, row);
      }
    }
    const counts = (row) => {
      const source = filtered ? filtered.get(row.folder) ?? {} : row;
      return {
        count: Number(source.count ?? 0),
        editable: Number(source.editable ?? 0),
        edited: Number(source.edited ?? 0),
        unedited: Number(source.unedited ?? 0),
      };
    };
    return this.db.prepare(`
      SELECT folder, COUNT(*) AS count, MIN(captured_at) AS first_capture,
             MAX(captured_at) AS last_capture,
             SUM(CASE WHEN captured_at IS NULL THEN 1 ELSE 0 END) AS undated,
             SUM(CASE WHEN media_type = 'raw' THEN 1 ELSE 0 END) AS editable,
             SUM(CASE WHEN media_type = 'raw' AND is_edited = 1 THEN 1 ELSE 0 END) AS edited,
             SUM(CASE WHEN media_type = 'raw' AND is_edited = 0 THEN 1 ELSE 0 END) AS unedited
      FROM photos WHERE root_key = ?
      GROUP BY folder ORDER BY folder
    `).all(this.rootKey).map((row) => {
      const workflow = workflowForFolder(row.folder, this.rootWorkflow, this.extraLabels);
      return {
        folder: row.folder,
        name: row.folder ? path.basename(row.folder) : '根目錄',
        workflow,
        namingStatus: folderNamingStatus(row.folder, workflow, this.rootWorkflow),
        ...counts(row),
        allCount: Number(row.count),
        undated: Number(row.undated),
        firstCapture: row.first_capture,
        lastCapture: row.last_capture,
      };
    });
  }

  assetsForFolder(folder) {
    const selected = String(folder ?? '');
    if (!selected) throw new TypeError('folder is required');
    return this.db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM photos related
         WHERE related.root_key = p.root_key AND related.capture_group_id = p.capture_group_id) AS related_count
      FROM photos p
      WHERE root_key = ? AND folder = ?
      ORDER BY relative_path, id
      LIMIT 10000
    `).all(this.rootKey, selected).map(internalAsset);
  }

  facets(filters = {}) {
    // Each facet counts photos matching every other active filter (folder,
    // time slices, markers, other facets), but never filters by itself, so
    // its other options stay visible with the counts you would get by switching.
    const where = (skipped) => {
      const scope = this.scopeClauses(filters, new Set([skipped]));
      const clauses = [...scope.clauses];
      const editState = String(filters.editState ?? '').toLowerCase();
      if (editState === 'edited') clauses.push("media_type = 'raw' AND is_edited = 1");
      if (editState === 'unedited') clauses.push("media_type = 'raw' AND is_edited = 0");
      return {
        sql: scope.empty ? ' AND 0' : clauses.map((clause) => ` AND ${clause}`).join(''),
        parameters: scope.empty ? [] : scope.parameters,
      };
    };
    const formatScope = where('format');
    const formats = this.db.prepare(`
      SELECT extension, media_type, COUNT(*) AS count FROM photos
      WHERE root_key = ?${formatScope.sql} GROUP BY extension, media_type ORDER BY extension
    `).all(this.rootKey, ...formatScope.parameters).map((row) => ({
      format: row.extension.slice(1).toUpperCase(),
      mediaType: row.media_type,
      count: Number(row.count),
    }));
    const cameraScope = where('camera');
    const cameras = this.db.prepare(`
      SELECT camera_model, COUNT(*) AS count FROM photos
      WHERE root_key = ? AND camera_model IS NOT NULL AND camera_model <> ''${cameraScope.sql}
      GROUP BY camera_model ORDER BY camera_model
    `).all(this.rootKey, ...cameraScope.parameters).map((row) => ({ model: row.camera_model, count: Number(row.count) }));
    const focalScope = where('focal');
    const focalCounts = this.db.prepare(`
      SELECT ${FOCAL_BUCKET_CASE} AS bucket, COUNT(*) AS count FROM photos
      WHERE root_key = ? AND media_type <> 'video'${focalScope.sql}
      GROUP BY bucket
    `).all(this.rootKey, ...focalScope.parameters);
    const countByBucket = new Map(focalCounts.map((row) => [row.bucket, Number(row.count)]));
    const focalRanges = [...FOCAL_RANGES, FOCAL_UNKNOWN]
      .map(({ id, label }) => ({ id, label, count: countByBucket.get(id) ?? 0 }))
      .filter((range) => range.count > 0);
    return { formats, cameras, focalRanges };
  }

  timeSlices(folder, intervalMinutes = 60, { includeSubfolders = false } = {}) {
    const interval = Number(intervalMinutes);
    if (![15, 60, 240].includes(interval)) throw new TypeError('interval must be 15, 60, or 240 minutes');
    const [clause, values] = folderClause(folder, includeSubfolders);
    const rows = this.db.prepare(`
      SELECT captured_at FROM photos
      WHERE root_key = ? AND ${clause} AND captured_at IS NOT NULL
      ORDER BY captured_at
    `).all(this.rootKey, ...values);
    const total = Number(this.db.prepare(`
      SELECT COUNT(*) AS count FROM photos WHERE root_key = ? AND ${clause}
    `).get(this.rootKey, ...values).count);
    const bucketMilliseconds = interval * 60 * 1000;
    const taipeiOffset = 8 * 60 * 60 * 1000;
    const counts = new Map();
    for (const row of rows) {
      const utc = Date.parse(row.captured_at);
      if (Number.isNaN(utc)) continue;
      const start = Math.floor((utc + taipeiOffset) / bucketMilliseconds) * bucketMilliseconds - taipeiOffset;
      counts.set(start, (counts.get(start) ?? 0) + 1);
    }
    const slices = [...counts.entries()].map(([start, count]) => ({
      start: new Date(start).toISOString(),
      end: new Date(start + bucketMilliseconds).toISOString(),
      count,
    }));
    return {
      folder: String(folder),
      timezone: 'Asia/Taipei',
      intervalMinutes: interval,
      total,
      dated: rows.length,
      undated: total - rows.length,
      slicingRecommended: total > 100,
      slices,
    };
  }

  get(id) {
    const row = this.db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM photos related
         WHERE related.root_key = p.root_key AND related.capture_group_id = p.capture_group_id) AS related_count
      FROM photos p WHERE root_key = ? AND id = ?
    `).get(this.rootKey, id);
    return internalAsset(row);
  }

  // Every photo (not video) with what the LRC XMP import needs (D-103).
  xmpCandidates() {
    return this.db.prepare(`
      SELECT id, name, stem, extension, media_type, relative_path FROM photos
      WHERE root_key = ? AND media_type <> 'video'
      ORDER BY relative_path
    `).all(this.rootKey).map((row) => ({
      id: row.id, name: row.name, stem: row.stem, extension: row.extension,
      mediaType: row.media_type, relativePath: row.relative_path,
    }));
  }

  sourcePath(item) {
    if (!item?.relativePath) throw new Error('Media item has no source file');
    return this.resolveRelative(item.relativePath);
  }

  close() {
    this.db.close();
  }
}
