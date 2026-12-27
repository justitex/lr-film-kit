import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { COLOR_GRADE_FIELDS } from '../public/color-pipeline.js';
import { CROP_ASPECT_RATIOS } from '../public/geometry-tools.js';
import { normalizeSkinAreas, SKIN_AREA_BITS } from '../public/portrait-regions.js';
import { normalizeLocalMasks } from '../public/local-adjust.js';

export const DEFAULT_RECIPE = Object.freeze({
  profile: 'FL3',
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlightCompression: 0,
  shadowCompression: 0,
  black: 0,
  saturation: 0,
  denoise: 'off',
  noiseLuminance: 0,
  noiseDetail: 50,
  noiseColor: 0,
  skinSmoothing: 0,
  skinSmoothingAreas: Object.freeze(['face']),
  toneContrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  sharpen: false,
  lensCorrection: false,
  lensDistortion: false,
  lensVignette: false,
  lensChromaticAberration: false,
  coarseRotation: 0,
  straighten: 0,
  cropEnabled: false,
  cropAspect: 'original',
  cropScale: 1,
  cropCenterX: 0.5,
  cropCenterY: 0.5,
  cropLeft: 0,
  cropTop: 0,
  cropRight: 1,
  cropBottom: 1,
  whiteBalance: 'asShot',
  temperature: null,
  tint: null,
  vibrance: 0,
  hslHue: Object.freeze([0, 0, 0, 0, 0, 0, 0, 0]),
  hslSaturation: Object.freeze([0, 0, 0, 0, 0, 0, 0, 0]),
  hslLuminance: Object.freeze([0, 0, 0, 0, 0, 0, 0, 0]),
  // Color Grading: gradeShadowHue/Sat/Lum, Midtone, Highlight, Global, gradeBlending, gradeBalance.
  ...Object.fromEntries(Object.entries(COLOR_GRADE_FIELDS).map(([field, spec]) => [field, spec.default])),
  // AI 局部遮罩 (D-108)：遮罩圖不存，只存種類與調整值；每次輸出時重新偵測。
  masks: Object.freeze([]),
});

export const PRIMARY_PROFILE_VALUES = Object.freeze([
  'ST', 'PT', 'NT', 'VV', 'VV2', 'FL', 'FL2', 'FL3', 'SH', 'IN', 'BW',
]);
const PROFILE_VALUES = new Set(PRIMARY_PROFILE_VALUES);

// Sony Creative Look / Creative Style as written by the camera (ExifTool
// Sony:CreativeStyle), mapped onto the matching Adobe Camera Matching profile.
const CREATIVE_STYLE_PROFILES = Object.freeze({
  standard: 'ST', portrait: 'PT', neutral: 'NT', vivid: 'VV', 'b&w': 'BW', bw: 'BW',
});

export function asShotProfile(metadata) {
  const style = String(metadata?.CreativeStyle ?? '').trim();
  if (!style) return null;
  const upper = style.toUpperCase();
  if (PROFILE_VALUES.has(upper)) return upper;
  return CREATIVE_STYLE_PROFILES[style.toLowerCase()] ?? null;
}
const DENOISE_VALUES = new Set(['off', 'auto', 'high']);
const COARSE_ROTATION_VALUES = new Set([0, 90, 180, 270]);
export const CROP_ASPECT_VALUES = Object.freeze(['original', 'free', 'custom', ...Object.keys(CROP_ASPECT_RATIOS)]);
const CROP_ASPECTS = new Set(CROP_ASPECT_VALUES);
const RECIPE_COLUMNS = `profile, exposure, brightness, contrast, highlight_compression,
             shadow_compression, black_level, saturation, denoise, sharpen, skin_smoothing, skin_areas, lens_correction,
             lens_distortion, lens_vignette, lens_chromatic_aberration, coarse_rotation,
             straighten, crop_enabled, crop_aspect, crop_scale, crop_center_x, crop_center_y,
             crop_left, crop_top, crop_right, crop_bottom, white_balance, temperature, tint,
             vibrance, hsl_json, noise_luminance, noise_detail, noise_color, tone_json, is_edited, created_at`;

function recipeTableSql(tableName = 'recipe_revisions') {
  return `
    CREATE TABLE IF NOT EXISTS ${tableName} (
      photo_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      profile TEXT NOT NULL CHECK (profile IN ('ST', 'PT', 'NT', 'VV', 'VV2', 'FL', 'FL2', 'FL3', 'SH', 'IN', 'BW')),
      exposure REAL NOT NULL CHECK (exposure BETWEEN -5 AND 5),
      brightness REAL NOT NULL DEFAULT 0,
      contrast REAL NOT NULL CHECK (contrast BETWEEN -100 AND 100),
      highlight_compression REAL NOT NULL DEFAULT 0,
      shadow_compression REAL NOT NULL DEFAULT 0,
      black_level REAL NOT NULL DEFAULT 0,
      saturation REAL NOT NULL CHECK (saturation BETWEEN -100 AND 100),
      denoise TEXT NOT NULL DEFAULT 'off',
      sharpen INTEGER NOT NULL DEFAULT 0,
      skin_smoothing REAL NOT NULL DEFAULT 0,
      skin_areas INTEGER NOT NULL DEFAULT 1,
      lens_correction INTEGER NOT NULL DEFAULT 0,
      lens_distortion INTEGER NOT NULL DEFAULT 0,
      lens_vignette INTEGER NOT NULL DEFAULT 0,
      lens_chromatic_aberration INTEGER NOT NULL DEFAULT 0,
      coarse_rotation INTEGER NOT NULL DEFAULT 0,
      straighten REAL NOT NULL DEFAULT 0,
      crop_enabled INTEGER NOT NULL DEFAULT 0,
      crop_aspect TEXT NOT NULL DEFAULT 'original',
      crop_scale REAL NOT NULL DEFAULT 1,
      crop_center_x REAL NOT NULL DEFAULT 0.5,
      crop_center_y REAL NOT NULL DEFAULT 0.5,
      crop_left REAL,
      crop_top REAL,
      crop_right REAL,
      crop_bottom REAL,
      white_balance TEXT NOT NULL DEFAULT 'asShot',
      temperature REAL,
      tint REAL,
      vibrance REAL NOT NULL DEFAULT 0,
      hsl_json TEXT,
      noise_luminance REAL,
      noise_detail REAL,
      noise_color REAL,
      tone_json TEXT,
      is_edited INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      PRIMARY KEY (photo_id, revision)
    );
  `;
}

// 快照 (D-107)：使用者命名保存的一份完整配方，和儲存版本分開；最多 30 個／張。
export const SNAPSHOT_LIMIT = 30;
export const SNAPSHOT_NAME_MAX = 40;
const SNAPSHOT_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS recipe_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    photo_id TEXT NOT NULL,
    name TEXT NOT NULL,
    recipe_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS recipe_snapshots_photo ON recipe_snapshots (photo_id, created_at);
`;

export function normalizeSnapshotName(input) {
  // eslint-disable-next-line no-control-regex
  const name = String(input ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!name) throw new TypeError('快照需要名稱');
  if ([...name].length > SNAPSHOT_NAME_MAX) throw new TypeError(`快照名稱最多 ${SNAPSHOT_NAME_MAX} 個字`);
  return name;
}

export class RecipeConflictError extends Error {
  constructor(message = 'Recipe was updated by another client') {
    super(message);
    this.name = 'RecipeConflictError';
  }
}

function finiteNumber(value, field, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new TypeError(`${field} must be between ${minimum} and ${maximum}`);
  }
  return number;
}

export function normalizeRecipe(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Recipe must be a JSON object');
  }
  const profile = String(input.profile ?? '');
  if (!PROFILE_VALUES.has(profile)) throw new TypeError(`profile must be one of: ${PRIMARY_PROFILE_VALUES.join(', ')}`);
  const denoise = String(input.denoise ?? 'off');
  if (!DENOISE_VALUES.has(denoise)) throw new TypeError('denoise must be off, auto, or high');
  const legacyLensCorrection = Boolean(input.lensCorrection);
  const lensDistortion = input.lensDistortion === undefined
    ? legacyLensCorrection
    : Boolean(input.lensDistortion);
  const lensVignette = input.lensVignette === undefined
    ? legacyLensCorrection
    : Boolean(input.lensVignette);
  const lensChromaticAberration = input.lensChromaticAberration === undefined
    ? legacyLensCorrection
    : Boolean(input.lensChromaticAberration);
  const coarseRotation = Number(input.coarseRotation ?? 0);
  if (!COARSE_ROTATION_VALUES.has(coarseRotation)) {
    throw new TypeError('coarseRotation must be 0, 90, 180, or 270');
  }
  const cropAspect = String(input.cropAspect ?? 'original');
  if (!CROP_ASPECTS.has(cropAspect)) {
    throw new TypeError(`cropAspect must be one of: ${CROP_ASPECT_VALUES.join(', ')}`);
  }
  const cropRect = normalizeCropRect(input);
  return {
    profile,
    exposure: finiteNumber(input.exposure, 'exposure', -5, 5),
    brightness: finiteNumber(input.brightness ?? 0, 'brightness', -100, 100),
    contrast: finiteNumber(input.contrast, 'contrast', -100, 100),
    highlightCompression: finiteNumber(input.highlightCompression ?? 0, 'highlightCompression', 0, 100),
    shadowCompression: finiteNumber(input.shadowCompression ?? 0, 'shadowCompression', 0, 100),
    black: finiteNumber(input.black ?? 0, 'black', -100, 100),
    saturation: finiteNumber(input.saturation, 'saturation', -100, 100),
    denoise,
    sharpen: Boolean(input.sharpen),
    skinSmoothing: finiteNumber(input.skinSmoothing ?? 0, 'skinSmoothing', 0, 100),
    skinSmoothingAreas: normalizeSkinAreas(input.skinSmoothingAreas),
    lensCorrection: lensDistortion || lensVignette || lensChromaticAberration,
    lensDistortion,
    lensVignette,
    lensChromaticAberration,
    coarseRotation,
    straighten: finiteNumber(input.straighten ?? 0, 'straighten', -45, 45),
    cropEnabled: Boolean(input.cropEnabled),
    cropAspect,
    cropScale: finiteNumber(input.cropScale ?? 1, 'cropScale', 1, 4),
    cropCenterX: finiteNumber(input.cropCenterX ?? 0.5, 'cropCenterX', 0, 1),
    cropCenterY: finiteNumber(input.cropCenterY ?? 0.5, 'cropCenterY', 0, 1),
    ...cropRect,
    ...normalizeColor(input),
    ...normalizeNoise(input, denoise),
    ...normalizeTone(input),
    masks: normalizeLocalMasks(input.masks),
  };
}

export function recipesEquivalent(left, right) {
  return JSON.stringify(normalizeRecipe(left)) === JSON.stringify(normalizeRecipe(right));
}

export function recipeHasEdits(recipe, defaultRecipe = DEFAULT_RECIPE) {
  return !recipesEquivalent(recipe, defaultRecipe);
}

export const TONE_FIELDS = Object.freeze(['toneContrast', 'highlights', 'shadows', 'whites', 'blacks']);

// Lightroom Basic panel tone: Contrast, Highlights, Shadows, Whites, Blacks (−100…100).
function normalizeTone(input) {
  return Object.fromEntries(TONE_FIELDS.map((field) => [field, finiteNumber(input[field] ?? 0, field, -100, 100)]));
}

function toneFromJson(text) {
  let parsed = null;
  try {
    parsed = JSON.parse(text ?? 'null');
  } catch {
    parsed = null;
  }
  let masks = [];
  try {
    masks = normalizeLocalMasks(parsed?.masks);
  } catch {
    masks = [];
  }
  return {
    ...Object.fromEntries(TONE_FIELDS.map((field) => {
      const value = Number(parsed?.[field] ?? 0);
      return [field, Number.isFinite(value) ? value : 0];
    })),
    masks,
  };
}

// Tone panel JSON also carries the AI masks (no schema change, like grade in hsl_json).
function toneJson(recipe) {
  const tone = Object.fromEntries(TONE_FIELDS.map((field) => [field, recipe[field]]));
  return JSON.stringify(recipe.masks?.length ? { ...tone, masks: recipe.masks } : tone);
}

// First-generation recipes only had denoise = off | auto | high.
export function legacyNoise(denoise) {
  return { noiseLuminance: { auto: 25, high: 50 }[denoise] ?? 0, noiseDetail: 50, noiseColor: 0 };
}

// Lightroom-style noise reduction: Luminance, Detail, Color (0–100).
function normalizeNoise(input, denoise) {
  const legacy = legacyNoise(denoise);
  return {
    noiseLuminance: finiteNumber(input.noiseLuminance ?? legacy.noiseLuminance, 'noiseLuminance', 0, 100),
    noiseDetail: finiteNumber(input.noiseDetail ?? legacy.noiseDetail, 'noiseDetail', 0, 100),
    noiseColor: finiteNumber(input.noiseColor ?? legacy.noiseColor, 'noiseColor', 0, 100),
  };
}

function hslValues(value, field) {
  if (value === undefined || value === null) return [0, 0, 0, 0, 0, 0, 0, 0];
  if (!Array.isArray(value) || value.length !== 8) throw new TypeError(`${field} must list 8 colours`);
  return value.map((entry) => finiteNumber(entry ?? 0, field, -100, 100));
}

// Lightroom-style white balance (Temperature/Tint) and colour panel.
function normalizeColor(input) {
  const whiteBalance = String(input.whiteBalance ?? 'asShot');
  if (!['asShot', 'custom'].includes(whiteBalance)) throw new TypeError('whiteBalance must be asShot or custom');
  return {
    whiteBalance,
    temperature: whiteBalance === 'custom' ? finiteNumber(input.temperature, 'temperature', 2000, 50000) : null,
    tint: whiteBalance === 'custom' ? finiteNumber(input.tint ?? 0, 'tint', -150, 150) : null,
    vibrance: finiteNumber(input.vibrance ?? 0, 'vibrance', -100, 100),
    hslHue: hslValues(input.hslHue, 'hslHue'),
    hslSaturation: hslValues(input.hslSaturation, 'hslSaturation'),
    hslLuminance: hslValues(input.hslLuminance, 'hslLuminance'),
    ...normalizeColorGrade(input),
  };
}

function normalizeColorGrade(input) {
  return Object.fromEntries(Object.entries(COLOR_GRADE_FIELDS).map(([field, spec]) => (
    [field, finiteNumber(input?.[field] ?? spec.default, field, spec.min, spec.max)])));
}

// Colour panel JSON: HSL bands plus the Color Grading fields (stored together, no schema change).
function hslFromJson(text) {
  try {
    const parsed = JSON.parse(text ?? 'null');
    return {
      hslHue: hslValues(parsed?.hue, 'hslHue'),
      hslSaturation: hslValues(parsed?.saturation, 'hslSaturation'),
      hslLuminance: hslValues(parsed?.luminance, 'hslLuminance'),
      ...normalizeColorGrade(parsed?.grade ?? {}),
    };
  } catch {
    return hslFromJson(null);
  }
}

function colorPanelJson(recipe) {
  return JSON.stringify({
    hue: recipe.hslHue, saturation: recipe.hslSaturation, luminance: recipe.hslLuminance,
    grade: Object.fromEntries(Object.keys(COLOR_GRADE_FIELDS).map((field) => [field, recipe[field]])),
  });
}

// Lightroom-style free crop rectangle. Missing fields mean a first-generation
// recipe that still uses cropAspect/cropScale/cropCenter.
function normalizeCropRect(input) {
  const fields = ['cropLeft', 'cropTop', 'cropRight', 'cropBottom'];
  const present = fields.filter((field) => input[field] !== undefined && input[field] !== null);
  if (present.length === 0) return { cropLeft: null, cropTop: null, cropRight: null, cropBottom: null };
  if (present.length !== fields.length) throw new TypeError('cropLeft, cropTop, cropRight, and cropBottom must be set together');
  const rect = Object.fromEntries(fields.map((field) => [field, finiteNumber(input[field], field, 0, 1)]));
  if (rect.cropRight - rect.cropLeft < 0.01 || rect.cropBottom - rect.cropTop < 0.01) {
    throw new TypeError('Crop rectangle must be at least 1% wide and tall');
  }
  return rect;
}

function noiseFromRow(row) {
  const legacy = legacyNoise(row.denoise ?? 'off');
  return {
    noiseLuminance: row.noise_luminance === null || row.noise_luminance === undefined ? legacy.noiseLuminance : Number(row.noise_luminance),
    noiseDetail: row.noise_detail === null || row.noise_detail === undefined ? legacy.noiseDetail : Number(row.noise_detail),
    noiseColor: row.noise_color === null || row.noise_color === undefined ? legacy.noiseColor : Number(row.noise_color),
  };
}

function nullableNumber(value) {
  return value === null || value === undefined ? null : Number(value);
}

function skinAreasToMask(areas) {
  return normalizeSkinAreas(areas).reduce((mask, area) => mask | (1 << SKIN_AREA_BITS.indexOf(area)), 0);
}

// Rows saved before 024 may carry the legacy 'legs' bit; normalizing turns it
// into thighs + calves so old recipes look the same.
function skinAreasFromMask(value) {
  const mask = Number.isSafeInteger(Number(value)) ? Number(value) : 1;
  return normalizeSkinAreas(SKIN_AREA_BITS.filter((_, index) => (mask & (1 << index)) !== 0));
}

function mapRow(photoId, row) {
  if (!row) return { photoId, revision: 0, updatedAt: null, isEdited: false, ...DEFAULT_RECIPE };
  return {
    photoId,
    revision: Number(row.revision),
    updatedAt: row.created_at,
    isEdited: Boolean(row.is_edited),
    profile: row.profile,
    exposure: Number(row.exposure),
    brightness: Number(row.brightness ?? 0),
    contrast: Number(row.contrast),
    highlightCompression: Number(row.highlight_compression ?? 0),
    shadowCompression: Number(row.shadow_compression ?? 0),
    black: Number(row.black_level ?? 0),
    saturation: Number(row.saturation),
    denoise: row.denoise ?? 'off',
    sharpen: Boolean(row.sharpen),
    skinSmoothing: Number(row.skin_smoothing ?? 0),
    skinSmoothingAreas: skinAreasFromMask(row.skin_areas),
    lensCorrection: Boolean(row.lens_distortion || row.lens_vignette || row.lens_chromatic_aberration),
    lensDistortion: Boolean(row.lens_distortion),
    lensVignette: Boolean(row.lens_vignette),
    lensChromaticAberration: Boolean(row.lens_chromatic_aberration),
    coarseRotation: Number(row.coarse_rotation ?? 0),
    straighten: Number(row.straighten ?? 0),
    cropEnabled: Boolean(row.crop_enabled),
    cropAspect: row.crop_aspect ?? 'original',
    cropScale: Number(row.crop_scale ?? 1),
    cropCenterX: Number(row.crop_center_x ?? 0.5),
    cropCenterY: Number(row.crop_center_y ?? 0.5),
    cropLeft: nullableNumber(row.crop_left),
    cropTop: nullableNumber(row.crop_top),
    cropRight: nullableNumber(row.crop_right),
    cropBottom: nullableNumber(row.crop_bottom),
    whiteBalance: row.white_balance ?? 'asShot',
    temperature: nullableNumber(row.temperature),
    tint: nullableNumber(row.tint),
    vibrance: Number(row.vibrance ?? 0),
    ...hslFromJson(row.hsl_json),
    ...noiseFromRow(row),
    ...toneFromJson(row.tone_json),
  };
}

export class RecipeStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(recipeTableSql());
    this.db.exec(SNAPSHOT_TABLE_SQL);
    const columns = new Set(this.db.prepare('PRAGMA table_info(recipe_revisions)').all().map((column) => column.name));
    const migrations = [
      ['brightness', 'REAL NOT NULL DEFAULT 0'],
      ['highlight_compression', 'REAL NOT NULL DEFAULT 0'],
      ['shadow_compression', 'REAL NOT NULL DEFAULT 0'],
      ['black_level', 'REAL NOT NULL DEFAULT 0'],
      ['denoise', "TEXT NOT NULL DEFAULT 'off'"],
      ['sharpen', 'INTEGER NOT NULL DEFAULT 0'],
      ['skin_smoothing', 'REAL NOT NULL DEFAULT 0'],
      ['skin_areas', 'INTEGER NOT NULL DEFAULT 1'],
      ['lens_correction', 'INTEGER NOT NULL DEFAULT 0'],
      ['lens_distortion', 'INTEGER NOT NULL DEFAULT 0'],
      ['lens_vignette', 'INTEGER NOT NULL DEFAULT 0'],
      ['lens_chromatic_aberration', 'INTEGER NOT NULL DEFAULT 0'],
      ['coarse_rotation', 'INTEGER NOT NULL DEFAULT 0'],
      ['straighten', 'REAL NOT NULL DEFAULT 0'],
      ['crop_enabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['crop_aspect', "TEXT NOT NULL DEFAULT 'original'"],
      ['crop_scale', 'REAL NOT NULL DEFAULT 1'],
      ['crop_center_x', 'REAL NOT NULL DEFAULT 0.5'],
      ['crop_center_y', 'REAL NOT NULL DEFAULT 0.5'],
      ['crop_left', 'REAL'],
      ['crop_top', 'REAL'],
      ['crop_right', 'REAL'],
      ['crop_bottom', 'REAL'],
      ['white_balance', "TEXT NOT NULL DEFAULT 'asShot'"],
      ['temperature', 'REAL'],
      ['tint', 'REAL'],
      ['vibrance', 'REAL NOT NULL DEFAULT 0'],
      ['hsl_json', 'TEXT'],
      ['noise_luminance', 'REAL'],
      ['noise_detail', 'REAL'],
      ['noise_color', 'REAL'],
      ['tone_json', 'TEXT'],
      ['is_edited', 'INTEGER NOT NULL DEFAULT 1'],
    ];
    for (const [name, definition] of migrations) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE recipe_revisions ADD COLUMN ${name} ${definition}`);
    }
    if (!columns.has('lens_distortion')) {
      this.db.exec(`
        UPDATE recipe_revisions SET
          lens_distortion = lens_correction,
          lens_vignette = lens_correction,
          lens_chromatic_aberration = lens_correction
      `);
    }

    const tableDefinition = this.db.prepare(`
      SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'recipe_revisions'
    `).get()?.sql ?? '';
    if (!tableDefinition.includes("'BW'") || !tableDefinition.includes("'VV2'")) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(recipeTableSql('recipe_revisions_v2'));
        this.db.exec(`
          INSERT INTO recipe_revisions_v2
            (photo_id, revision, profile, exposure, brightness, contrast, highlight_compression,
             shadow_compression, black_level, saturation, denoise, sharpen, skin_smoothing, skin_areas, lens_correction,
             lens_distortion, lens_vignette, lens_chromatic_aberration, coarse_rotation,
             straighten, crop_enabled, crop_aspect, crop_scale, crop_center_x, crop_center_y,
             crop_left, crop_top, crop_right, crop_bottom, white_balance, temperature, tint,
             vibrance, hsl_json, noise_luminance, noise_detail, noise_color, tone_json, is_edited, created_at)
          SELECT photo_id, revision, profile, exposure, brightness, contrast, highlight_compression,
                 shadow_compression, black_level, saturation, denoise, sharpen, skin_smoothing, skin_areas, lens_correction,
                 lens_distortion, lens_vignette, lens_chromatic_aberration, coarse_rotation,
                 straighten, crop_enabled, crop_aspect, crop_scale, crop_center_x, crop_center_y,
                 crop_left, crop_top, crop_right, crop_bottom, white_balance, temperature, tint,
                 vibrance, hsl_json, noise_luminance, noise_detail, noise_color, tone_json, is_edited, created_at
          FROM recipe_revisions;
          DROP TABLE recipe_revisions;
          ALTER TABLE recipe_revisions_v2 RENAME TO recipe_revisions;
        `);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  get(photoId) {
    const row = this.db.prepare(`
      SELECT revision, ${RECIPE_COLUMNS}
      FROM recipe_revisions WHERE photo_id = ? ORDER BY revision DESC LIMIT 1
    `).get(photoId);
    return mapRow(photoId, row);
  }

  history(photoId, limit = 20) {
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    return this.db.prepare(`
      SELECT revision, ${RECIPE_COLUMNS}
      FROM recipe_revisions WHERE photo_id = ? ORDER BY revision DESC LIMIT ?
    `).all(photoId, safeLimit).map((row) => mapRow(photoId, row));
  }

  latestEditStates() {
    return this.db.prepare(`
      SELECT latest.photo_id AS photoId, latest.is_edited AS isEdited, latest.created_at AS updatedAt
      FROM recipe_revisions latest
      WHERE latest.revision = (
        SELECT MAX(candidate.revision) FROM recipe_revisions candidate
        WHERE candidate.photo_id = latest.photo_id
      )
      ORDER BY latest.photo_id
    `).all().map((row) => ({
      photoId: row.photoId,
      isEdited: Boolean(row.isEdited),
      updatedAt: row.updatedAt,
    }));
  }

  reconcileEditState(photoId, defaultRecipe = DEFAULT_RECIPE) {
    const current = this.get(photoId);
    if (current.revision === 0) {
      return { photoId, isEdited: false, updatedAt: null };
    }
    const isEdited = recipeHasEdits(current, defaultRecipe);
    this.db.prepare(`
      UPDATE recipe_revisions SET is_edited = ?
      WHERE photo_id = ? AND revision = ?
    `).run(isEdited ? 1 : 0, photoId, current.revision);
    return { photoId, isEdited, updatedAt: current.updatedAt };
  }

  snapshots(photoId) {
    return this.db.prepare(`
      SELECT snapshot_id, name, recipe_json, created_at FROM recipe_snapshots
      WHERE photo_id = ? ORDER BY created_at DESC, rowid DESC
    `).all(photoId).map((row) => ({
      id: row.snapshot_id, name: row.name, createdAt: row.created_at, recipe: JSON.parse(row.recipe_json),
    }));
  }

  createSnapshot(photoId, name, input, { now = new Date() } = {}) {
    const cleanName = normalizeSnapshotName(name);
    const recipe = normalizeRecipe(input);
    const count = Number(this.db.prepare('SELECT COUNT(*) AS n FROM recipe_snapshots WHERE photo_id = ?').get(photoId).n);
    if (count >= SNAPSHOT_LIMIT) throw new RangeError(`每張照片最多 ${SNAPSHOT_LIMIT} 個快照，請先刪掉不需要的`);
    const snapshot = { id: randomUUID(), name: cleanName, createdAt: now.toISOString(), recipe };
    this.db.prepare(`
      INSERT INTO recipe_snapshots (snapshot_id, photo_id, name, recipe_json, created_at) VALUES (?, ?, ?, ?, ?)
    `).run(snapshot.id, photoId, snapshot.name, JSON.stringify(recipe), snapshot.createdAt);
    return snapshot;
  }

  deleteSnapshot(photoId, snapshotId) {
    return Number(this.db.prepare('DELETE FROM recipe_snapshots WHERE photo_id = ? AND snapshot_id = ?')
      .run(photoId, String(snapshotId ?? '')).changes) > 0;
  }

  migratePhotoIds(migrations = []) {
    let copied = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const copy = this.db.prepare(`
        INSERT OR IGNORE INTO recipe_revisions
          (photo_id, revision, profile, exposure, brightness, contrast, highlight_compression,
           shadow_compression, black_level, saturation, denoise, sharpen, skin_smoothing, skin_areas, lens_correction,
           lens_distortion, lens_vignette, lens_chromatic_aberration, coarse_rotation,
           straighten, crop_enabled, crop_aspect, crop_scale, crop_center_x, crop_center_y,
           crop_left, crop_top, crop_right, crop_bottom, white_balance, temperature, tint,
           vibrance, hsl_json, noise_luminance, noise_detail, noise_color, tone_json, is_edited, created_at)
        SELECT ?, revision, profile, exposure, brightness, contrast, highlight_compression,
               shadow_compression, black_level, saturation, denoise, sharpen, skin_smoothing, skin_areas, lens_correction,
               lens_distortion, lens_vignette, lens_chromatic_aberration, coarse_rotation,
               straighten, crop_enabled, crop_aspect, crop_scale, crop_center_x, crop_center_y,
               crop_left, crop_top, crop_right, crop_bottom, white_balance, temperature, tint,
               vibrance, hsl_json, noise_luminance, noise_detail, noise_color, tone_json, is_edited, created_at
        FROM recipe_revisions WHERE photo_id = ?
      `);
      // 快照跟著照片走；新 id 已有快照時不重複複製。
      const copySnapshots = this.db.prepare(`
        INSERT INTO recipe_snapshots (snapshot_id, photo_id, name, recipe_json, created_at)
        SELECT lower(hex(randomblob(16))), ?, name, recipe_json, created_at
        FROM recipe_snapshots WHERE photo_id = ?
          AND NOT EXISTS (SELECT 1 FROM recipe_snapshots existing WHERE existing.photo_id = ?)
      `);
      for (const { oldId, newId } of migrations) {
        if (!oldId || !newId || oldId === newId) continue;
        copied += Number(copy.run(newId, oldId).changes);
        copySnapshots.run(newId, oldId, newId);
      }
      this.db.exec('COMMIT');
      return copied;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  save(photoId, input, expectedRevision, { defaultRecipe = DEFAULT_RECIPE } = {}) {
    const recipe = normalizeRecipe(input);
    const isEdited = recipeHasEdits(recipe, defaultRecipe);
    const expected = Number(expectedRevision);
    if (!Number.isSafeInteger(expected) || expected < 0) {
      throw new TypeError('baseRevision must be a non-negative integer');
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.get(photoId);
      if (current.revision !== expected) throw new RecipeConflictError();
      const revision = current.revision + 1;
      const createdAt = new Date().toISOString();
      this.db.prepare(`
        INSERT INTO recipe_revisions
          (photo_id, revision, profile, exposure, brightness, contrast, highlight_compression,
           shadow_compression, black_level, saturation, denoise, sharpen, skin_smoothing, skin_areas, lens_correction,
           lens_distortion, lens_vignette, lens_chromatic_aberration, coarse_rotation,
           straighten, crop_enabled, crop_aspect, crop_scale, crop_center_x, crop_center_y,
           crop_left, crop_top, crop_right, crop_bottom, white_balance, temperature, tint,
           vibrance, hsl_json, noise_luminance, noise_detail, noise_color, tone_json, is_edited, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        photoId, revision, recipe.profile, recipe.exposure, recipe.brightness,
        recipe.contrast, recipe.highlightCompression, recipe.shadowCompression,
        recipe.black, recipe.saturation, recipe.denoise,
        recipe.sharpen ? 1 : 0, recipe.skinSmoothing, skinAreasToMask(recipe.skinSmoothingAreas), recipe.lensCorrection ? 1 : 0,
        recipe.lensDistortion ? 1 : 0, recipe.lensVignette ? 1 : 0,
        recipe.lensChromaticAberration ? 1 : 0, recipe.coarseRotation, recipe.straighten,
        recipe.cropEnabled ? 1 : 0, recipe.cropAspect, recipe.cropScale,
        recipe.cropCenterX, recipe.cropCenterY, recipe.cropLeft, recipe.cropTop,
        recipe.cropRight, recipe.cropBottom, recipe.whiteBalance, recipe.temperature, recipe.tint,
        recipe.vibrance,
        colorPanelJson(recipe),
        recipe.noiseLuminance, recipe.noiseDetail, recipe.noiseColor,
        toneJson(recipe), isEdited ? 1 : 0, createdAt,
      );
      this.db.exec('COMMIT');
      return this.get(photoId);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  rollback(photoId, targetRevision, expectedRevision, options = {}) {
    const target = Number(targetRevision);
    if (!Number.isSafeInteger(target) || target < 0) {
      throw new TypeError('targetRevision must be a non-negative integer');
    }
    const recipe = target === 0
      ? DEFAULT_RECIPE
      : this.history(photoId, 100).find((item) => item.revision === target);
    if (!recipe) throw new RangeError('Recipe revision not found');
    return this.save(photoId, recipe, expectedRevision, options);
  }

  close() {
    this.db.close();
  }
}
