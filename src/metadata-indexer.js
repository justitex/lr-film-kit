import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { probeVideo } from './video-proxy.js';

const execFileAsync = promisify(execFile);
const DEFAULT_OFFSET = '+08:00';

export function parseExifDate(value, defaultOffset = DEFAULT_OFFSET) {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2})?$/u);
  if (!match || match[1] === '0000') return null;
  const fraction = match[7] ? `.${match[7].slice(0, 3).padEnd(3, '0')}` : '';
  const explicitZone = match[8];
  const zone = explicitZone
    ? (explicitZone === 'Z' || explicitZone.includes(':')
        ? explicitZone
        : `${explicitZone.slice(0, 3)}:${explicitZone.slice(3)}`)
    : defaultOffset;
  const instant = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${fraction}${zone}`);
  if (Number.isNaN(instant.getTime())) return null;
  return {
    iso: instant.toISOString(),
    timezone: explicitZone ? zone : (defaultOffset === DEFAULT_OFFSET ? 'Asia/Taipei' : defaultOffset),
    assumedTimezone: !explicitZone,
  };
}

function firstDate(metadata, candidates, defaultOffset = DEFAULT_OFFSET) {
  for (const candidate of candidates) {
    const original = metadata[candidate.field];
    const parsed = parseExifDate(original, defaultOffset);
    if (parsed) return { ...candidate, original: String(original), parsed };
  }
  return null;
}

export function captureMetadataFor(metadata = {}, mediaType) {
  const candidates = mediaType === 'video'
    ? [
        { field: 'MediaCreateDate', confidence: 'medium' },
        { field: 'TrackCreateDate', confidence: 'medium' },
        { field: 'CreateDate', confidence: 'medium' },
        { field: 'FfprobeCreationTime', confidence: 'medium' },
        { field: 'FileModifyDate', confidence: 'inferred' },
      ]
    : [
        { field: 'DateTimeOriginal', confidence: 'high' },
        { field: 'CreateDate', confidence: 'medium' },
        { field: 'FileModifyDate', confidence: 'inferred' },
      ];
  const selected = firstDate(metadata, candidates, metadata.OffsetTimeOriginal || DEFAULT_OFFSET);
  const technical = {
    ...(metadata.Make ? { cameraMake: String(metadata.Make) } : {}),
    ...(metadata.Model ? { cameraModel: String(metadata.Model) } : {}),
    ...(metadata.LensModel ? { lensModel: String(metadata.LensModel) } : {}),
    ...(Number.isFinite(Number(metadata.FocalLength)) ? { focalLength: Number(metadata.FocalLength) } : {}),
    // Zero means "unknown" in EXIF; only a positive value is a real equivalent.
    ...(Number(metadata.FocalLengthIn35mmFormat) > 0 ? { focalLength35mm: Number(metadata.FocalLengthIn35mmFormat) } : {}),
    ...(metadata.ExposureTime ? { exposureTime: String(metadata.ExposureTime) } : {}),
    ...(Number.isFinite(Number(metadata.FNumber)) ? { aperture: Number(metadata.FNumber) } : {}),
    ...(Number.isFinite(Number(metadata.ISO)) ? { iso: Math.round(Number(metadata.ISO)) } : {}),
    ...(Number.isFinite(Number(metadata.GPSLatitude)) ? { gpsLatitude: Number(metadata.GPSLatitude) } : {}),
    ...(Number.isFinite(Number(metadata.GPSLongitude)) ? { gpsLongitude: Number(metadata.GPSLongitude) } : {}),
    ...(Number.isFinite(Number(metadata.VideoDuration)) ? { duration: Number(metadata.VideoDuration) } : {}),
    ...(Number.isFinite(Number(metadata.VideoWidth)) ? { videoWidth: Number(metadata.VideoWidth) } : {}),
    ...(Number.isFinite(Number(metadata.VideoHeight)) ? { videoHeight: Number(metadata.VideoHeight) } : {}),
    ...(metadata.VideoCodec ? { videoCodec: String(metadata.VideoCodec) } : {}),
    ...(metadata.AudioCodec ? { audioCodec: String(metadata.AudioCodec) } : {}),
    ...(Number.isFinite(Number(metadata.VideoFrameRate)) ? { frameRate: Number(metadata.VideoFrameRate) } : {}),
  };
  if (!selected) return { confidence: 'missing', ...technical };
  return {
    capturedAt: selected.parsed.iso,
    source: selected.field,
    original: selected.original,
    timezone: selected.parsed.timezone,
    confidence: selected.confidence,
    ...technical,
  };
}

export async function indexMetadataBatch(catalog, items, { ffprobePath } = {}) {
  if (!Array.isArray(items) || items.length === 0) return 0;
  const sources = items.map((item) => catalog.sourcePath(item));
  const sourceToItem = new Map(sources.map((source, index) => [path.resolve(source), items[index]]));
  const tags = [
    '-json', '-n', '-api', 'QuickTimeUTC=1',
    '-DateTimeOriginal', '-OffsetTimeOriginal', '-CreateDate',
    '-MediaCreateDate', '-TrackCreateDate', '-FileModifyDate',
    '-Make', '-Model', '-LensModel', '-FocalLength', '-FocalLengthIn35mmFormat', '-ExposureTime', '-FNumber', '-ISO',
    '-GPSLatitude', '-GPSLongitude',
  ];
  let stdout;
  try {
    ({ stdout } = await execFileAsync('/opt/homebrew/bin/exiftool', [...tags, ...sources], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }));
  } catch (error) {
    if (!error.stdout?.trim().startsWith('[')) throw error;
    stdout = error.stdout;
  }
  const records = JSON.parse(stdout);
  let indexed = 0;
  const processed = new Set();
  for (const record of records) {
    const item = sourceToItem.get(path.resolve(record.SourceFile));
    if (!item) continue;
    processed.add(item.id);
    let combined = record;
    if (item.mediaType === 'video') {
      const video = await probeVideo(catalog.sourcePath(item), { ffprobePath }).catch(() => null);
      if (video) {
        combined = {
          ...record,
          FfprobeCreationTime: video.creationTime,
          VideoDuration: video.duration,
          VideoWidth: video.width,
          VideoHeight: video.height,
          VideoCodec: video.videoCodec,
          AudioCodec: video.audioCodec,
          VideoFrameRate: video.frameRate,
          ...(video.location && !record.GPSLatitude && !record.GPSLongitude ? {
            GPSLatitude: video.location.latitude,
            GPSLongitude: video.location.longitude,
          } : {}),
        };
      }
    }
    if (catalog.recordCaptureMetadata(item.id, captureMetadataFor(combined, item.mediaType))) indexed += 1;
  }
  for (const item of items) {
    if (processed.has(item.id)) continue;
    if (catalog.recordCaptureMetadata(item.id, { confidence: 'missing' })) indexed += 1;
  }
  return indexed;
}
