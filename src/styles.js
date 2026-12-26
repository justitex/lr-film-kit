import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  HSL_BAND_COUNT, normalizeStyleSettings, STYLE_PROFILE_VALUES, styleSettingsFromRecipe,
} from '../public/style-merge.js';
import {
  descriptionAttributes, MAX_XMP_IMPORT_BYTES, XMP_COLOR_GRADE_ATTRIBUTES, XMP_HSL_BANDS,
} from './xmp-recipes.js';

export const MAX_STYLE_NAME = 80;
const MAX_SOURCE_TEXT = 512;
const STYLE_ID = /^[A-Za-z0-9_-]{8,64}$/u;
const SOURCE_KINDS = new Set(['xmp', 'photo', 'film-lab']);

const SCALAR_ATTRIBUTES = Object.freeze({
  'crs:Exposure2012': 'exposure',
  'crs:Contrast2012': 'toneContrast',
  'crs:Highlights2012': 'highlights',
  'crs:Shadows2012': 'shadows',
  'crs:Whites2012': 'whites',
  'crs:Blacks2012': 'blacks',
  'crs:Vibrance': 'vibrance',
  'crs:Saturation': 'saturation',
  ...Object.fromEntries(Object.entries(XMP_COLOR_GRADE_ATTRIBUTES).map(([field, attribute]) => [attribute, field])),
});

// crs: attributes that describe the file or preset rather than a look.
const XMP_BOOKKEEPING = new Set([
  'PresetType', 'Cluster', 'Name', 'UUID', 'SupportsAmount', 'SupportsColor', 'SupportsMonochrome',
  'SupportsHighDynamicRange', 'SupportsNormalDynamicRange', 'SupportsSceneReferred', 'SupportsOutputReferred',
  'CameraModelRestriction', 'Copyright', 'ContactInfo', 'Version', 'ProcessVersion', 'HasSettings',
  'AlreadyApplied', 'HasCrop', 'WhiteBalance', 'Temperature', 'Tint', 'CameraProfile',
]);

export class StyleNotFoundError extends Error {
  constructor() {
    super('Style not found');
    this.name = 'StyleNotFoundError';
  }
}

function normalizeName(value) {
  const name = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (!name) throw new TypeError('Style name is required');
  if ([...name].length > MAX_STYLE_NAME) throw new TypeError(`Style name must be at most ${MAX_STYLE_NAME} characters`);
  return name;
}

function normalizeSource(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Style source must be an object');
  const kind = String(value.kind ?? 'xmp');
  if (!SOURCE_KINDS.has(kind)) throw new TypeError(`Unsupported style source: ${kind}`);
  const source = { kind };
  for (const field of ['label', 'url', 'jobId', 'creator', 'mode']) {
    if (value[field] === undefined || value[field] === null || value[field] === '') continue;
    const text = String(value[field]);
    if (text.length > MAX_SOURCE_TEXT) throw new TypeError(`source.${field} is too long`);
    source[field] = text;
  }
  if (Array.isArray(value.ignored)) {
    source.ignored = value.ignored.slice(0, 64).map((entry) => String(entry).slice(0, 64));
  }
  return source;
}

function finiteAttribute(attributes, name) {
  const raw = attributes[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be numeric`);
  return value;
}

/**
 * Read a partial style from an XMP preset or sidecar. Only settings that are
 * actually present become part of the style; everything else on the target
 * photo stays as it is. Look settings LR film cannot render are reported in
 * `ignored` instead of being silently dropped.
 */
export function styleFromXmp(xmp) {
  if (typeof xmp !== 'string' || xmp.trim() === '') throw new TypeError('XMP content is required');
  if (Buffer.byteLength(xmp, 'utf8') > MAX_XMP_IMPORT_BYTES) throw new TypeError('XMP file must not exceed 16 MiB');
  const attributes = descriptionAttributes(xmp);
  if (String(attributes['crs:AlreadyApplied']).toLowerCase() === 'true') {
    throw new RangeError('This XMP describes pixels with settings already applied and cannot be used as a style');
  }
  const presetName = attributes['crs:Name'] ? String(attributes['crs:Name']).trim() : presetNameElement(xmp);

  // Written by styleToXmp: the exact partial style, so a round trip loses nothing.
  if (attributes['lrfilm:Style']) {
    let payload;
    try {
      payload = JSON.parse(attributes['lrfilm:Style']);
    } catch {
      throw new TypeError('lrfilm:Style is not valid JSON');
    }
    if (payload?.schemaVersion !== 1 || !payload.settings) throw new TypeError('lrfilm:Style schema is not supported');
    return { settings: normalizeStyleSettings(payload.settings), ignored: [], presetName };
  }

  if (attributes['lrfilm:Recipe']) {
    let payload;
    try {
      payload = JSON.parse(attributes['lrfilm:Recipe']);
    } catch {
      throw new TypeError('lrfilm:Recipe is not valid JSON');
    }
    if (payload?.schemaVersion !== 1 || !payload.recipe) throw new TypeError('lrfilm:Recipe schema is not supported');
    return { settings: styleSettingsFromRecipe(payload.recipe), ignored: [], presetName };
  }

  const settings = {};
  const cameraProfile = String(attributes['crs:CameraProfile'] ?? '').replace(/^Camera\s+/u, '');
  const ignored = [];
  if (STYLE_PROFILE_VALUES.includes(cameraProfile)) settings.profile = cameraProfile;
  else if (attributes['crs:CameraProfile']) ignored.push(`CameraProfile=${attributes['crs:CameraProfile']}`);

  for (const [attribute, field] of Object.entries(SCALAR_ATTRIBUTES)) {
    const value = finiteAttribute(attributes, attribute);
    if (value !== undefined) settings[field] = value;
  }
  const temperature = finiteAttribute(attributes, 'crs:Temperature');
  if (temperature !== undefined && (attributes['crs:WhiteBalance'] ?? 'Custom') !== 'As Shot') {
    settings.whiteBalance = 'custom';
    settings.temperature = temperature;
    settings.tint = finiteAttribute(attributes, 'crs:Tint') ?? 0;
  }
  for (const [field, prefix] of [['hslHue', 'Hue'], ['hslSaturation', 'Saturation'], ['hslLuminance', 'Luminance']]) {
    const bands = XMP_HSL_BANDS.map((band) => finiteAttribute(attributes, `crs:${prefix}Adjustment${band}`) ?? null);
    if (bands.some((value) => value !== null)) settings[field] = bands;
  }

  const handled = new Set([...Object.keys(SCALAR_ATTRIBUTES),
    ...XMP_HSL_BANDS.flatMap((band) => ['Hue', 'Saturation', 'Luminance'].map((p) => `crs:${p}Adjustment${band}`))]);
  for (const [name, value] of Object.entries(attributes)) {
    if (!name.startsWith('crs:') || handled.has(name)) continue;
    const short = name.slice(4);
    if (XMP_BOOKKEEPING.has(short)) continue;
    // Zero / neutral values change nothing, so they are not worth a warning.
    if (value === '' || value === '0' || value === '+0' || value === '0.00' || value === 'False') continue;
    ignored.push(`${short}=${value}`);
  }
  if (Object.keys(settings).length === 0) {
    throw new RangeError('This XMP has no colour or tone settings LR film can use as a style');
  }
  return { settings: normalizeStyleSettings(settings), ignored, presetName };
}

// Lightroom writes the preset name as <crs:Name><rdf:Alt><rdf:li>…</rdf:li></rdf:Alt></crs:Name>.
function presetNameElement(xmp) {
  const match = String(xmp).match(/<crs:Name>\s*<rdf:Alt>\s*<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/u);
  return match ? decodeXmlText(match[1]).trim() : '';
}

function decodeXmlText(value) {
  return String(value).replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<').replaceAll('&amp;', '&');
}

function escapeXml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll('\r', '&#xD;').replaceAll('\n', '&#xA;');
}

function xmpNumber(value, digits = 0) {
  const number = Number(value);
  if (digits > 0) return (number >= 0 ? '+' : '') + number.toFixed(digits);
  const rounded = Number.isInteger(number) ? number : Number(number.toFixed(6));
  return String(rounded);
}

/**
 * A style as a Lightroom-style develop preset (.xmp). Only the settings the
 * style actually carries are written, so it stays a partial look, and the exact
 * style rides along in lrfilm:Style for a lossless LR film → LR film round trip.
 * Drop the file in another LR film's style inbox (or 匯入 XMP…) to import it.
 */
export function styleToXmp(style) {
  const settings = normalizeStyleSettings(style?.settings);
  const name = normalizeName(style?.name);
  const attributes = {
    'crs:PresetType': 'Normal',
    'crs:Cluster': 'LR film',
    'crs:UUID': createHash('sha256').update(`${style.id ?? ''}\n${name}`).digest('hex').slice(0, 32).toUpperCase(),
    'crs:SupportsAmount': 'True',
    'crs:SupportsColor': 'True',
    'crs:SupportsMonochrome': 'True',
    'crs:SupportsHighDynamicRange': 'True',
    'crs:SupportsNormalDynamicRange': 'True',
    'crs:SupportsSceneReferred': 'True',
    'crs:SupportsOutputReferred': 'True',
    'crs:CameraModelRestriction': '',
    'crs:Copyright': '',
    'crs:ContactInfo': '',
    'crs:Version': '15.4',
    'crs:ProcessVersion': '15.4',
  };
  if (settings.profile) attributes['crs:CameraProfile'] = `Camera ${settings.profile}`;
  if (settings.whiteBalance === 'custom') {
    attributes['crs:WhiteBalance'] = 'Custom';
    attributes['crs:Temperature'] = xmpNumber(settings.temperature);
    attributes['crs:Tint'] = xmpNumber(settings.tint);
  }
  for (const [attribute, field] of Object.entries(SCALAR_ATTRIBUTES)) {
    if (settings[field] === undefined) continue;
    attributes[attribute] = xmpNumber(settings[field], field === 'exposure' ? 2 : 0);
  }
  for (const [field, prefix] of [['hslHue', 'Hue'], ['hslSaturation', 'Saturation'], ['hslLuminance', 'Luminance']]) {
    if (!settings[field]) continue;
    XMP_HSL_BANDS.forEach((band, index) => {
      const value = settings[field][index];
      if (value !== null && value !== undefined) attributes[`crs:${prefix}Adjustment${band}`] = xmpNumber(value);
    });
  }
  attributes['crs:HasSettings'] = 'True';
  attributes['lrfilm:Style'] = JSON.stringify({ schemaVersion: 1, settings });
  const lines = Object.entries(attributes).map(([key, value]) => `    ${key}="${escapeXml(value)}"`);
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="LR film">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    xmlns:lrfilm="https://lr-film.local/ns/1.0/"
${lines.join('\n')}>
   <crs:Name>
    <rdf:Alt>
     <rdf:li xml:lang="x-default">${escapeXml(name)}</rdf:li>
    </rdf:Alt>
   </crs:Name>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    settings: JSON.parse(row.settings_json),
    source: JSON.parse(row.source_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class StyleStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS styles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        source_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS style_inbox (
        file_name TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        file_style_name TEXT NOT NULL,
        style_id TEXT,
        imported_at TEXT NOT NULL
      );
    `);
  }

  list() {
    return this.db.prepare('SELECT * FROM styles ORDER BY updated_at DESC, name COLLATE NOCASE').all().map(mapRow);
  }

  get(id) {
    if (!STYLE_ID.test(String(id ?? ''))) return null;
    return mapRow(this.db.prepare('SELECT * FROM styles WHERE id = ?').get(String(id)));
  }

  require(id) {
    const style = this.get(id);
    if (!style) throw new StyleNotFoundError();
    return style;
  }

  create({ name, settings, source } = {}) {
    const now = new Date().toISOString();
    const style = {
      id: randomUUID().replaceAll('-', ''),
      name: normalizeName(name),
      settings: normalizeStyleSettings(settings),
      source: normalizeSource(source),
    };
    this.db.prepare(`
      INSERT INTO styles (id, name, settings_json, source_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(style.id, style.name, JSON.stringify(style.settings), JSON.stringify(style.source), now, now);
    return this.get(style.id);
  }

  rename(id, name) {
    this.require(id);
    this.db.prepare('UPDATE styles SET name = ?, updated_at = ? WHERE id = ?')
      .run(normalizeName(name), new Date().toISOString(), String(id));
    return this.get(id);
  }

  delete(id) {
    this.require(id);
    this.db.prepare('DELETE FROM styles WHERE id = ?').run(String(id));
  }

  /** Replace a style's settings/source and optionally its name (used by the inbox). */
  replace(id, { name, settings, source }) {
    const current = this.require(id);
    this.db.prepare('UPDATE styles SET name = ?, settings_json = ?, source_json = ?, updated_at = ? WHERE id = ?').run(
      name === undefined ? current.name : normalizeName(name),
      JSON.stringify(normalizeStyleSettings(settings)),
      JSON.stringify(normalizeSource(source)),
      new Date().toISOString(),
      String(id),
    );
    return this.get(id);
  }

  inboxRecord(fileName) {
    return this.db.prepare('SELECT * FROM style_inbox WHERE file_name = ?').get(String(fileName)) ?? null;
  }

  inboxRecordByHash(hash) {
    return this.db.prepare('SELECT * FROM style_inbox WHERE content_hash = ? LIMIT 1').get(String(hash)) ?? null;
  }

  recordInbox({ fileName, hash, styleName, styleId }) {
    this.db.prepare(`
      INSERT INTO style_inbox (file_name, content_hash, file_style_name, style_id, imported_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(file_name) DO UPDATE SET content_hash = excluded.content_hash,
        file_style_name = excluded.file_style_name, style_id = excluded.style_id, imported_at = excluded.imported_at
    `).run(String(fileName), String(hash), String(styleName), styleId ?? null, new Date().toISOString());
  }

  close() {
    this.db.close();
  }
}

export const STYLE_HSL_BAND_COUNT = HSL_BAND_COUNT;
