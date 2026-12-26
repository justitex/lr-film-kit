import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { cacheArtifactIsFresh, catalogValidationEpoch } from './cache-freshness.js';

const execFileAsync = promisify(execFile);
const inFlight = new Map();

function ratio(value) {
  const [numerator, denominator] = String(value ?? '').split('/').map(Number);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return numerator / denominator;
}

export function parseIso6709(value) {
  const match = String(value ?? '').trim().match(/^([+-]\d{2}(?:\.\d+)?)([+-]\d{3}(?:\.\d+)?)/u);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

export function videoInfoFromProbe(value) {
  const probe = typeof value === 'string' ? JSON.parse(value) : value;
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video') ?? {};
  const audio = streams.find((stream) => stream.codec_type === 'audio') ?? null;
  const duration = Number(probe?.format?.duration ?? video.duration);
  const frameRate = ratio(video.avg_frame_rate) ?? ratio(video.r_frame_rate);
  const formatTags = probe?.format?.tags ?? {};
  const location = parseIso6709(
    formatTags['com.apple.quicktime.location.ISO6709'] ?? formatTags.location,
  );
  return {
    duration: Number.isFinite(duration) && duration >= 0 ? duration : null,
    width: Number.isFinite(Number(video.width)) ? Number(video.width) : null,
    height: Number.isFinite(Number(video.height)) ? Number(video.height) : null,
    videoCodec: video.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    frameRate: Number.isFinite(frameRate) ? frameRate : null,
    creationTime: video.tags?.creation_time ?? formatTags.creation_time ?? null,
    location,
  };
}

export async function probeVideo(source, {
  ffprobePath = '/opt/homebrew/bin/ffprobe', runner = execFileAsync,
} = {}) {
  try {
    const { stdout } = await runner(ffprobePath, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', source,
    ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    return videoInfoFromProbe(stdout);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function proxyArguments(source, output) {
  return [
    '-hide_banner', '-loglevel', 'error', '-i', source,
    '-map', '0:v:0', '-map', '0:a:0?',
    // ffmpeg autorotates before filters, so iw/ih are display dimensions: fit
    // portrait clips in 720x1280 and keep both sides even for libx264.
    '-vf', "scale='if(gte(iw,ih),1280,720)':'if(gte(iw,ih),720,1280)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-map_metadata', '0',
    '-y', output,
  ];
}

export function posterArguments(source, output, size = 320) {
  return [
    '-hide_banner', '-loglevel', 'error', '-i', source,
    '-vf', `thumbnail=90,scale=${size}:${size}:force_original_aspect_ratio=decrease`,
    '-frames:v', '1', '-q:v', '3', '-y', output,
  ];
}

export function parseByteRange(header, size) {
  if (!header) return null;
  const match = String(header).match(/^bytes=(\d*)-(\d*)$/u);
  if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(size) || size <= 0) {
    throw new RangeError('Invalid byte range');
  }
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) throw new RangeError('Invalid byte range');
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 0 || start >= size || end < start) throw new RangeError('Invalid byte range');
  return { start, end: Math.min(end, size - 1), length: Math.min(end, size - 1) - start + 1 };
}

export class VideoProxyManager {
  constructor({ cacheRoot, ffmpegPath = '/opt/homebrew/bin/ffmpeg', runner = execFileAsync }) {
    this.outputRoot = path.join(cacheRoot, 'video-proxies');
    this.ffmpegPath = ffmpegPath;
    this.runner = runner;
  }

  async _ensure(catalog, item, kind, buildArguments) {
    if (item.mediaType !== 'video') throw new TypeError('Video proxy requires an MP4 media item');
    const source = catalog.sourcePath(item);
    const extension = kind.startsWith('poster-') ? '.jpg' : '.mp4';
    const output = path.join(this.outputRoot, `${item.id}-${kind}${extension}`);
    const validatedAfter = catalogValidationEpoch(catalog);
    if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
    const key = `${item.id}:${kind}`;
    if (inFlight.has(key)) return inFlight.get(key);
    const work = (async () => {
      if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
      await mkdir(this.outputRoot, { recursive: true });
      const temporary = path.join(this.outputRoot, `.${randomUUID()}-${kind}${extension}`);
      try {
        try {
          await this.runner(this.ffmpegPath, buildArguments(source, temporary), {
            encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
          });
        } catch (error) {
          if (error.code === 'ENOENT') {
            throw new Error(`ffmpeg executable not found at ${this.ffmpegPath}`);
          }
          throw error;
        }
        const temporaryStat = await stat(temporary);
        if (!temporaryStat.isFile() || temporaryStat.size === 0) throw new Error('ffmpeg produced an empty video artifact');
        await rename(temporary, output);
        return output;
      } finally {
        await rm(temporary, { force: true });
      }
    })();
    inFlight.set(key, work);
    try {
      return await work;
    } finally {
      inFlight.delete(key);
    }
  }

  ensureProxy(catalog, item) {
    return this._ensure(catalog, item, '720p', proxyArguments);
  }

  ensurePoster(catalog, item, requestedSize) {
    const size = Number(requestedSize);
    if (![320, 640, 1600].includes(size)) throw new TypeError('Unsupported poster size');
    return this._ensure(catalog, item, `poster-${size}`, (source, output) => posterArguments(source, output, size));
  }
}

export async function pruneVideoCache(directory, maxBytes, keepPath = null) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { totalBytes: 0, removed: 0 };
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || !/\.(?:mp4|jpg)$/iu.test(entry.name)) continue;
    const filePath = path.join(directory, entry.name);
    const details = await stat(filePath);
    files.push({ filePath, size: details.size, mtimeMs: details.mtimeMs });
  }
  let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let removed = 0;
  for (const file of files.sort((left, right) => left.mtimeMs - right.mtimeMs)) {
    if (totalBytes <= maxBytes) break;
    if (keepPath && path.resolve(file.filePath) === path.resolve(keepPath)) continue;
    await rm(file.filePath, { force: true });
    totalBytes -= file.size;
    removed += 1;
  }
  return { totalBytes, removed };
}
