import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { styleFromXmp } from './styles.js';
import { descriptionAttributes, MAX_XMP_IMPORT_BYTES } from './xmp-recipes.js';

// Style inbox: every .xmp file dropped into this folder (by Film Lab or by hand)
// becomes a style in the library.
//   - A file is identified by its name; unchanged content is never imported twice.
//   - Editing a file updates its style (and its name, unless the user renamed it).
//   - The same content under another file name is not duplicated.
//   - Removing a file never deletes its style, and deleting a style does not
//     bring it back while the file stays unchanged.

const MAX_SOURCE_NAME = 80;

// Bump when styleFromXmp learns new fields (e.g. Color Grading, D-057), so files
// imported by an older parser are read once more: their style is refreshed in
// place, and a style the user deleted stays deleted. Stored as "<sha256>:p<n>";
// records from before versioning hold the bare hash.
export const STYLE_PARSER_VERSION = 2;
const versionedHash = (hash) => `${hash}:p${STYLE_PARSER_VERSION}`;
const contentHash = (stored) => String(stored ?? '').split(':p')[0];

function styleSource(attributes, fileName, ignored) {
  if (attributes['filmlab:JobId']) {
    return {
      kind: 'film-lab',
      jobId: attributes['filmlab:JobId'],
      url: attributes['filmlab:SourceUrl'],
      creator: attributes['filmlab:Creator'],
      mode: attributes['filmlab:Mode'],
      label: fileName,
      ignored,
    };
  }
  return { kind: 'xmp', label: fileName, ignored };
}

function styleName(presetName, fileName) {
  const name = (presetName || path.basename(fileName, path.extname(fileName))).replace(/\s+/gu, ' ').trim();
  return [...name].slice(0, MAX_SOURCE_NAME).join('') || 'Imported style';
}

export class StyleInbox {
  constructor(directory, store, { minIntervalMs = 2000 } = {}) {
    this.directory = directory;
    this.store = store;
    this.minIntervalMs = minIntervalMs;
    this.running = null;
    this.lastScanAt = 0;
    this.failed = new Map(); // file name -> content hash already reported as unusable
  }

  /**
   * Scan the folder and report what changed in this scan. Concurrent callers share
   * one scan; calls within `minIntervalMs` of the last scan report nothing new.
   */
  scan({ force = false } = {}) {
    if (this.running) return this.running;
    if (!force && Date.now() - this.lastScanAt < this.minIntervalMs) {
      return Promise.resolve({ imported: [], updated: [], errors: [] });
    }
    this.running = this.#scan().finally(() => {
      this.lastScanAt = Date.now();
      this.running = null;
    });
    return this.running;
  }

  async #scan() {
    const result = { imported: [], updated: [], errors: [] };
    await mkdir(this.directory, { recursive: true });
    const entries = (await readdir(this.directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.xmp$/iu.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const fileName of entries) {
      let hash = '';
      try {
        const outcome = await this.#importFile(fileName, (value) => { hash = value; });
        this.failed.delete(fileName);
        if (outcome) result[outcome.kind].push({ file: fileName, styleId: outcome.style.id, name: outcome.style.name });
      } catch (error) {
        // Report a broken file once, not on every scan, until its content changes.
        if (this.failed.get(fileName) !== hash) result.errors.push({ file: fileName, error: error.message });
        this.failed.set(fileName, hash);
      }
    }
    return result;
  }

  async #importFile(fileName, noteHash) {
    const filePath = path.join(this.directory, fileName);
    const info = await lstat(filePath);
    if (!info.isFile()) return null;
    if (info.size > MAX_XMP_IMPORT_BYTES) throw new TypeError('XMP file must not exceed 16 MiB');
    const xmp = await readFile(filePath, 'utf8');
    const content = createHash('sha256').update(xmp).digest('hex');
    const hash = versionedHash(content);
    noteHash(hash);
    const record = this.store.inboxRecord(fileName);
    if (record?.content_hash === hash) return null;
    // Same file content, read by an older parser.
    const parserUpgrade = Boolean(record) && contentHash(record.content_hash) === content;

    const parsed = styleFromXmp(xmp);
    const name = styleName(parsed.presetName, fileName);
    const source = styleSource(descriptionAttributes(xmp), fileName, parsed.ignored);

    if (!record) {
      const twin = this.store.inboxRecordByHash(hash) ?? this.store.inboxRecordByHash(content);
      const twinStyle = twin?.style_id ? this.store.get(twin.style_id) : null;
      if (twinStyle) {
        this.store.recordInbox({ fileName, hash, styleName: name, styleId: twinStyle.id });
        return null;
      }
    }

    const existing = record?.style_id ? this.store.get(record.style_id) : null;
    if (existing) {
      // Keep a name the user chose in LR film; follow the file's name otherwise.
      const renamed = existing.name !== record.file_style_name;
      const style = this.store.replace(existing.id, {
        name: renamed ? undefined : name, settings: parsed.settings, source,
      });
      this.store.recordInbox({ fileName, hash, styleName: name, styleId: style.id });
      return { kind: 'updated', style };
    }
    if (parserUpgrade) {
      // The user deleted this style; a parser upgrade must not bring it back.
      this.store.recordInbox({ fileName, hash, styleName: record.file_style_name, styleId: record.style_id });
      return null;
    }
    const style = this.store.create({ name, settings: parsed.settings, source });
    this.store.recordInbox({ fileName, hash, styleName: style.name, styleId: style.id });
    return { kind: 'imported', style };
  }
}
