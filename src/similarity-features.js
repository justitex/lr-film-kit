import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export const SIMILARITY_FEATURE_VERSION = 3;
const FEATURE_EDGE = 64;

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function hammingDistance(left, right) {
  if (!/^[a-f0-9]{16}$/u.test(String(left)) || !/^[a-f0-9]{16}$/u.test(String(right))) {
    throw new TypeError('perceptual hashes must be 16 hexadecimal characters');
  }
  let bits = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let count = 0;
  while (bits) {
    count += Number(bits & 1n);
    bits >>= 1n;
  }
  return count;
}

function samplePixel(pixels, x, y, width = FEATURE_EDGE) {
  return pixels[y * width + x];
}

function lowFrequencyPerceptualHash(pixels, width, height) {
  const horizontal = Array.from({ length: 8 }, (_, frequency) => (
    Array.from({ length: width }, (_, position) => (
      Math.cos(Math.PI * (2 * position + 1) * frequency / (2 * width))
    ))
  ));
  const vertical = Array.from({ length: 8 }, (_, frequency) => (
    Array.from({ length: height }, (_, position) => (
      Math.cos(Math.PI * (2 * position + 1) * frequency / (2 * height))
    ))
  ));
  const coefficients = [];
  for (let verticalFrequency = 0; verticalFrequency < 8; verticalFrequency += 1) {
    for (let horizontalFrequency = 0; horizontalFrequency < 8; horizontalFrequency += 1) {
      let coefficient = 0;
      for (let y = 0; y < height; y += 1) {
        const verticalWeight = vertical[verticalFrequency][y];
        for (let x = 0; x < width; x += 1) {
          coefficient += samplePixel(pixels, x, y, width)
            * horizontal[horizontalFrequency][x] * verticalWeight;
        }
      }
      coefficients.push(coefficient);
    }
  }
  const sorted = coefficients.slice(1).sort((left, right) => left - right);
  const median = sorted[Math.floor(sorted.length / 2)];
  let hash = 0n;
  for (const coefficient of coefficients) {
    hash = (hash << 1n) | BigInt(coefficient > median);
  }
  return hash.toString(16).padStart(16, '0');
}

export function featureFromGrayscale(pixels, width = FEATURE_EDGE, height = FEATURE_EDGE) {
  if (!(pixels instanceof Uint8Array) && !Buffer.isBuffer(pixels)) {
    throw new TypeError('pixels must be 8-bit grayscale data');
  }
  if (width < 9 || height < 8 || pixels.length !== width * height) {
    throw new RangeError('grayscale feature input must be at least 9x8');
  }
  let sum = 0;
  let sumSquares = 0;
  let dark = 0;
  let bright = 0;
  for (const value of pixels) {
    sum += value;
    sumSquares += value * value;
    if (value <= 5) dark += 1;
    if (value >= 250) bright += 1;
  }
  const meanLuma = sum / pixels.length;
  const variance = Math.max(0, sumSquares / pixels.length - meanLuma * meanLuma);
  let laplacianSum = 0;
  let laplacianSquares = 0;
  let laplacianCount = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const center = samplePixel(pixels, x, y, width);
      const value = 4 * center
        - samplePixel(pixels, x - 1, y, width)
        - samplePixel(pixels, x + 1, y, width)
        - samplePixel(pixels, x, y - 1, width)
        - samplePixel(pixels, x, y + 1, width);
      laplacianSum += value;
      laplacianSquares += value * value;
      laplacianCount += 1;
    }
  }
  const laplacianMean = laplacianSum / laplacianCount;
  return {
    version: SIMILARITY_FEATURE_VERSION,
    pHash: lowFrequencyPerceptualHash(pixels, width, height),
    meanLuma,
    lumaStdDev: Math.sqrt(variance),
    sharpness: Math.max(0, laplacianSquares / laplacianCount - laplacianMean * laplacianMean),
    darkClipFraction: dark / pixels.length,
    brightClipFraction: bright / pixels.length,
  };
}

export async function extractSimilarityFeature(imagePath, {
  ffmpegPath = '/opt/homebrew/bin/ffmpeg', runner = execFileAsync,
} = {}) {
  const { stdout } = await runner(ffmpegPath, [
    '-v', 'error', '-i', imagePath,
    // A small aspect-ratio stretch is preferable here to letterboxing: black
    // padding would be counted as clipped shadow and corrupt exposure signals.
    '-vf', `scale=${FEATURE_EDGE}:${FEATURE_EDGE},format=gray`,
    '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: FEATURE_EDGE * FEATURE_EDGE * 2 });
  if (stdout.length !== FEATURE_EDGE * FEATURE_EDGE) {
    throw new Error(`Unexpected grayscale feature size: ${stdout.length}`);
  }
  return featureFromGrayscale(stdout);
}

export async function previewIdentity(previewPath) {
  const info = await stat(previewPath);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(previewPath)) hash.update(chunk);
  return `${info.size}:${hash.digest('hex')}`;
}

function publicFeature(row) {
  if (!row) return null;
  return {
    mediaId: row.media_id,
    sourceIdentity: row.source_identity,
    version: Number(row.algorithm_version),
    pHash: row.phash,
    meanLuma: Number(row.mean_luma),
    lumaStdDev: Number(row.luma_stddev),
    sharpness: Number(row.sharpness),
    darkClipFraction: Number(row.dark_clip_fraction),
    brightClipFraction: Number(row.bright_clip_fraction),
    updatedAt: row.updated_at,
  };
}

export class SimilarityFeatureStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS similarity_features (
        media_id TEXT PRIMARY KEY,
        source_identity TEXT NOT NULL,
        algorithm_version INTEGER NOT NULL,
        dhash TEXT NOT NULL,
        phash TEXT,
        mean_luma REAL NOT NULL,
        luma_stddev REAL NOT NULL,
        sharpness REAL NOT NULL,
        dark_clip_fraction REAL NOT NULL,
        bright_clip_fraction REAL NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS similarity_features_version
        ON similarity_features(algorithm_version, updated_at);
    `);
    const columns = new Set(this.db.prepare('PRAGMA table_info(similarity_features)').all()
      .map((column) => column.name));
    if (!columns.has('phash')) this.db.exec('ALTER TABLE similarity_features ADD COLUMN phash TEXT');
  }

  get(mediaId, sourceIdentity) {
    const row = this.db.prepare(`SELECT * FROM similarity_features
      WHERE media_id = ? AND source_identity = ? AND algorithm_version = ? AND phash IS NOT NULL`)
      .get(String(mediaId), String(sourceIdentity), SIMILARITY_FEATURE_VERSION);
    return publicFeature(row);
  }

  save(mediaId, sourceIdentity, feature) {
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO similarity_features
      (media_id, source_identity, algorithm_version, dhash, phash, mean_luma, luma_stddev,
       sharpness, dark_clip_fraction, bright_clip_fraction, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(media_id) DO UPDATE SET
        source_identity = excluded.source_identity,
        algorithm_version = excluded.algorithm_version,
        dhash = excluded.dhash,
        phash = excluded.phash,
        mean_luma = excluded.mean_luma,
        luma_stddev = excluded.luma_stddev,
        sharpness = excluded.sharpness,
        dark_clip_fraction = excluded.dark_clip_fraction,
        bright_clip_fraction = excluded.bright_clip_fraction,
        updated_at = excluded.updated_at`)
      .run(
        String(mediaId), String(sourceIdentity), SIMILARITY_FEATURE_VERSION,
        String(feature.pHash), String(feature.pHash), finite(feature.meanLuma), finite(feature.lumaStdDev),
        finite(feature.sharpness), finite(feature.darkClipFraction),
        finite(feature.brightClipFraction), now,
      );
    return this.get(mediaId, sourceIdentity);
  }

  close() { this.db.close(); }
}

