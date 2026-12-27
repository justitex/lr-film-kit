// 讀入 Lightroom Classic 寫在 XMP 裡的星等與色標（D-103）。
//
// Read only: LR film opens the .xmp sidecar next to a RAW file, or the XMP
// packet inside a JPEG, and never writes either. Importing only fills a field
// LR film has not set yet (rating 0 / color none); anything already marked in
// LR film wins and is reported as "kept". Flags (pick / reject) are not in
// LRC's XMP and are never touched here, so an import can never quarantine or
// hide a photo. Every import is saved so it can be undone as a whole.

import { randomUUID } from 'node:crypto';
import { open, readdir, readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

const LABEL_TO_COLOR = new Map(Object.entries({
  red: 'red', yellow: 'yellow', green: 'green', blue: 'blue', purple: 'purple',
  紅色: 'red', 黃色: 'yellow', 綠色: 'green', 藍色: 'blue', 紫色: 'purple',
  红色: 'red', 黄色: 'yellow', 绿色: 'green', 蓝色: 'blue',
  紅: 'red', 黃: 'yellow', 綠: 'green', 藍: 'blue', 紫: 'purple',
  rot: 'red', gelb: 'yellow', grün: 'green', blau: 'blue', lila: 'purple',
  rouge: 'red', jaune: 'yellow', vert: 'green', bleu: 'blue', violet: 'purple',
  赤: 'red', 黄: 'yellow', 緑: 'green', 青: 'blue',
}));
const JPEG_EXTENSIONS = new Set(['.jpg', '.jpeg']);
const XMP_NAMESPACE = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');
const MAX_SIDECAR_BYTES = 4 * 1024 * 1024;
const MAX_JPEG_HEADER_BYTES = 2 * 1024 * 1024;
export const MAX_SCAN_AGE_MS = 60 * 60 * 1000;

function xmlUnescape(text) {
  return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'").replaceAll('&amp;', '&');
}

function xmpField(xml, name) {
  const attribute = xml.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([^"']*)\\1`, 'u'));
  if (attribute) return xmlUnescape(attribute[2]).trim();
  const element = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`, 'u'));
  return element ? xmlUnescape(element[1]).trim() : null;
}

// { rating: 1–5 | null, color: 'red'… | null, unknownLabel: string | null }
export function parseXmpMarkers(xml) {
  const text = String(xml ?? '');
  const ratingText = xmpField(text, 'xmp:Rating');
  const rating = ratingText !== null && /^[1-5]$/u.test(ratingText) ? Number(ratingText) : null;
  const label = xmpField(text, 'xmp:Label');
  let color = null;
  let unknownLabel = null;
  if (label) {
    color = LABEL_TO_COLOR.get(label.toLowerCase()) ?? LABEL_TO_COLOR.get(label) ?? null;
    if (!color) unknownLabel = label.slice(0, 40);
  }
  return { rating, color, unknownLabel };
}

// XMP packet inside a JPEG: walk the segments up to the image data.
export async function readJpegXmp(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    let offset = 2;
    const first = Buffer.alloc(2);
    await handle.read(first, 0, 2, 0);
    if (first[0] !== 0xff || first[1] !== 0xd8) return null;
    while (offset < MAX_JPEG_HEADER_BYTES) {
      const { bytesRead } = await handle.read(header, 0, 4, offset);
      if (bytesRead < 4 || header[0] !== 0xff) return null;
      const marker = header[1];
      if (marker === 0xda || marker === 0xd9) return null;
      const length = header.readUInt16BE(2);
      if (length < 2) return null;
      if (marker === 0xe1 && length > XMP_NAMESPACE.length + 2) {
        const body = Buffer.alloc(length - 2);
        await handle.read(body, 0, body.length, offset + 4);
        if (body.subarray(0, XMP_NAMESPACE.length).equals(XMP_NAMESPACE)) {
          return body.subarray(XMP_NAMESPACE.length).toString('utf8');
        }
      }
      offset += 2 + length;
    }
    return null;
  } finally {
    await handle.close();
  }
}

// XMP inside a DNG (TIFF): tag 700 in the first IFD. LRC writes here, not a sidecar.
export async function readTiffXmp(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const head = Buffer.alloc(8);
    if ((await handle.read(head, 0, 8, 0)).bytesRead < 8) return null;
    const order = head.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM') return null;
    const little = order === 'II';
    const u16 = (buffer, at) => (little ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at));
    const u32 = (buffer, at) => (little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at));
    if (u16(head, 2) !== 42) return null;
    const ifd = u32(head, 4);
    const countBuffer = Buffer.alloc(2);
    if ((await handle.read(countBuffer, 0, 2, ifd)).bytesRead < 2) return null;
    const count = u16(countBuffer, 0);
    if (count === 0 || count > 1000) return null;
    const entries = Buffer.alloc(count * 12);
    if ((await handle.read(entries, 0, entries.length, ifd + 2)).bytesRead < entries.length) return null;
    for (let index = 0; index < count; index += 1) {
      const at = index * 12;
      if (u16(entries, at) !== 700) continue;
      const type = u16(entries, at + 2);
      const length = u32(entries, at + 4);
      if ((type !== 1 && type !== 7) || length === 0 || length > MAX_SIDECAR_BYTES) return null;
      if (length <= 4) return entries.subarray(at + 8, at + 8 + length).toString('utf8');
      const body = Buffer.alloc(length);
      const { bytesRead } = await handle.read(body, 0, length, u32(entries, at + 8));
      return body.subarray(0, bytesRead).toString('utf8');
    }
    return null;
  } finally {
    await handle.close();
  }
}

// LRC names a sidecar <stem>.xmp; some tools use <name>.xmp. Case-insensitive.
export function sidecarName(entries, item) {
  const wanted = [`${item.stem}.xmp`, `${item.name}.xmp`].map((name) => name.toLowerCase());
  for (const want of wanted) {
    const found = entries.get(want);
    if (found) return found;
  }
  return null;
}

async function mapLimit(items, limit, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index], index);
    }
  }));
}

/**
 * Scan for LRC markers and work out what an import would change.
 * candidates: [{ id, name, stem, extension, mediaType, relativePath }]
 * resolve(item) → absolute path; current(ids) → Map(id → marker state)
 */
export async function scanLrcXmp({ candidates, resolve, current, onProgress = () => {}, concurrency = 8 }) {
  const byDirectory = new Map();
  for (const item of candidates) {
    let absolute;
    try { absolute = resolve(item); } catch { continue; }
    const directory = path.dirname(absolute);
    if (!byDirectory.has(directory)) byDirectory.set(directory, []);
    byDirectory.get(directory).push({ item, absolute });
  }
  const found = new Map();
  const summary = {
    candidates: candidates.length, folders: byDirectory.size, unreadableFolders: 0,
    sidecars: 0, embedded: 0, unreadableFiles: 0, unknownLabels: {},
  };
  let done = 0;
  const directories = [...byDirectory.entries()];
  for (const [directory, entries] of directories) {
    let names;
    try {
      names = new Map((await readdir(directory)).map((name) => [name.toLowerCase(), name]));
    } catch {
      summary.unreadableFolders += 1;
      done += entries.length;
      onProgress(done, candidates.length);
      continue;
    }
    await mapLimit(entries, concurrency, async ({ item, absolute }) => {
      try {
        let xml = null;
        const sidecar = item.mediaType === 'raw' ? sidecarName(names, item) : null;
        if (sidecar) {
          const buffer = await readFile(path.join(directory, sidecar));
          if (buffer.length <= MAX_SIDECAR_BYTES) xml = buffer.toString('utf8');
          if (xml) summary.sidecars += 1;
        } else if (String(item.extension).toLowerCase().replace(/^\./u, '') === 'dng') {
          xml = await readTiffXmp(absolute);
          if (xml) summary.embedded += 1;
        } else if (JPEG_EXTENSIONS.has(`.${String(item.extension).toLowerCase().replace(/^\./u, '')}`)) {
          xml = await readJpegXmp(absolute);
          if (xml) summary.embedded += 1;
        }
        if (xml) {
          const parsed = parseXmpMarkers(xml);
          if (parsed.unknownLabel) summary.unknownLabels[parsed.unknownLabel] = (summary.unknownLabels[parsed.unknownLabel] ?? 0) + 1;
          if (parsed.rating !== null || parsed.color !== null) found.set(item.id, parsed);
        }
      } catch {
        summary.unreadableFiles += 1;
      }
      done += 1;
      if (done % 50 === 0) onProgress(done, candidates.length);
    });
    onProgress(done, candidates.length);
  }

  const states = current([...found.keys()]);
  const changes = [];
  const counts = { rating: 0, color: 0, same: 0, kept: 0 };
  for (const [mediaId, parsed] of found) {
    const state = states.get(mediaId) ?? { rating: 0, color: 'none', versions: { rating: 0, color: 0 } };
    for (const [field, value, empty] of [['rating', parsed.rating, 0], ['color', parsed.color, 'none']]) {
      if (value === null) continue;
      if (state[field] === value) counts.same += 1;
      else if (state[field] !== empty) counts.kept += 1;
      else {
        changes.push({ mediaId, field, value, baseVersion: state.versions[field] });
        counts[field] += 1;
      }
    }
  }
  return {
    scanId: randomUUID(),
    scannedAt: new Date().toISOString(),
    summary: { ...summary, photosWithMarkers: found.size, ...counts },
    changes,
  };
}

function importsDirectory(dataRoot) {
  return path.join(dataRoot, 'lrc-xmp-imports');
}

async function saveImport(dataRoot, record) {
  const directory = importsDirectory(dataRoot);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, `${record.importId}.json`);
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

export async function latestImport(dataRoot) {
  let names;
  try { names = (await readdir(importsDirectory(dataRoot))).filter((name) => name.endsWith('.json')); } catch { return null; }
  let latest = null;
  for (const name of names) {
    try {
      const record = JSON.parse(await readFile(path.join(importsDirectory(dataRoot), name), 'utf8'));
      if (!latest || record.appliedAt > latest.appliedAt) latest = record;
    } catch { /* ignore a damaged record */ }
  }
  if (!latest) return null;
  return {
    importId: latest.importId, appliedAt: latest.appliedAt, undoneAt: latest.undoneAt ?? null,
    applied: latest.items.length, rating: latest.items.filter((entry) => entry.field === 'rating').length,
    color: latest.items.filter((entry) => entry.field === 'color').length,
  };
}

function operationId() {
  return `lrcxmp-${randomUUID()}`;
}

// Apply a scan's plan. Re-checks each field right before writing: a field
// someone marked in LR film after the scan is left alone.
export async function applyLrcImport({ scan, markers, dataRoot, deviceId = 'lrc-xmp-import', now = Date.now() }) {
  if (!scan?.scanId) throw new TypeError('請先掃描');
  if (now - Date.parse(scan.scannedAt) > MAX_SCAN_AGE_MS) throw new TypeError('掃描結果已超過 1 小時，請重新掃描');
  const empty = { rating: 0, color: 'none' };
  const items = [];
  let skipped = 0;
  for (const change of scan.changes) {
    const state = markers.get(change.mediaId);
    if (state[change.field] !== empty[change.field] || state.versions[change.field] !== change.baseVersion) {
      skipped += 1;
      continue;
    }
    const result = markers.apply({
      operationId: operationId(), mediaId: change.mediaId, deviceId,
      field: change.field, value: change.value, baseVersion: change.baseVersion,
    });
    items.push({ mediaId: change.mediaId, field: change.field, value: change.value, version: result.resultingVersion });
  }
  const record = { importId: randomUUID(), scanId: scan.scanId, appliedAt: new Date(now).toISOString(), items };
  await saveImport(dataRoot, record);
  return { importId: record.importId, applied: items.length, skipped };
}

// Undo an import: put each field back to empty, unless it was changed again
// after the import (then LR film's newer marking stays).
export async function undoLrcImport({ importId, markers, dataRoot, deviceId = 'lrc-xmp-import', now = Date.now() }) {
  if (!/^[0-9a-f-]{36}$/u.test(String(importId ?? ''))) throw new TypeError('importId is invalid');
  const file = path.join(importsDirectory(dataRoot), `${importId}.json`);
  let record;
  try { record = JSON.parse(await readFile(file, 'utf8')); } catch { throw new TypeError('找不到這次匯入的紀錄'); }
  if (record.undoneAt) throw new TypeError('這次匯入已經復原過了');
  const empty = { rating: 0, color: 'none' };
  let reverted = 0;
  let kept = 0;
  for (const entry of record.items) {
    const state = markers.get(entry.mediaId);
    if (state.versions[entry.field] !== entry.version || state[entry.field] !== entry.value) {
      kept += 1;
      continue;
    }
    markers.apply({
      operationId: operationId(), mediaId: entry.mediaId, deviceId,
      field: entry.field, value: empty[entry.field], baseVersion: entry.version,
    });
    reverted += 1;
  }
  record.undoneAt = new Date(now).toISOString();
  await saveImport(dataRoot, record);
  return { reverted, kept };
}
