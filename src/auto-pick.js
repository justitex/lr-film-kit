import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { AUTO_PICK_ANALYSIS_VERSION, COLOR_BINS, COLOR_SIGNATURE_VERSION, EYE_CONTACT_VERSION } from '../public/auto-pick-score.js';
import { featureFromGrayscale, hammingDistance } from './similarity-features.js';
import { groupBurstCandidates } from './similar-groups.js';

// Auto-pick, stage 1: a background pass stores raw per-photo analysis (proxy
// sharpness, subject sharpness, clipping, Vision faces / body joints / person
// coverage). Scores are computed from it in public/auto-pick-score.js. The
// store is rebuildable: deleting auto-pick.sqlite only costs re-analysis.
// Nothing here changes flags, ratings, recipes or source files.

const execFileAsync = promisify(execFile);
const ANALYSIS_EDGE = 512;
const MASK_EDGE = 64;
const COLOR_EDGE = 64;

export class AutoPickStore {
  constructor(databasePath = ':memory:') {
    this.db = new DatabaseSync(databasePath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auto_pick_analysis (
        media_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        analysis_json TEXT,
        error TEXT,
        analyzed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auto_pick_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  get enabled() {
    const row = this.db.prepare("SELECT value FROM auto_pick_settings WHERE key = 'enabled'").get();
    return row ? row.value === '1' : true;
  }

  setEnabled(enabled) {
    this.db.prepare(`
      INSERT INTO auto_pick_settings (key, value) VALUES ('enabled', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(enabled ? '1' : '0');
  }

  /** Map mediaId -> { analysis | null, error | null } for the current version. */
  getMany(mediaIds) {
    const result = new Map();
    const statement = this.db.prepare('SELECT * FROM auto_pick_analysis WHERE media_id = ? AND version = ?');
    for (const mediaId of mediaIds) {
      const row = statement.get(mediaId, AUTO_PICK_ANALYSIS_VERSION);
      if (row) result.set(mediaId, { analysis: row.analysis_json ? JSON.parse(row.analysis_json) : null, error: row.error });
    }
    return result;
  }

  has(mediaId) {
    return Boolean(this.db.prepare('SELECT 1 FROM auto_pick_analysis WHERE media_id = ? AND version = ?')
      .get(mediaId, AUTO_PICK_ANALYSIS_VERSION));
  }

  /** Analysed without error but still missing the colour signature (added later). */
  needsColor(mediaId) {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM auto_pick_analysis WHERE media_id = ? AND version = ? AND error IS NULL
        AND json_extract(analysis_json, '$.color') IS NULL
    `).get(mediaId, AUTO_PICK_ANALYSIS_VERSION));
  }

  /** Has faces but was analysed before head pose and eyes were recorded. */
  needsEyes(mediaId) {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM auto_pick_analysis WHERE media_id = ? AND version = ? AND error IS NULL
        AND json_array_length(analysis_json, '$.faces') > 0
        AND COALESCE(json_extract(analysis_json, '$.eyes.v'), 0) < ?
    `).get(mediaId, AUTO_PICK_ANALYSIS_VERSION, EYE_CONTACT_VERSION));
  }

  /** A failed head/eye pass keeps the analysis and is not retried endlessly. */
  saveEyesError(mediaId, message) {
    this.db.prepare(`
      UPDATE auto_pick_analysis SET analysis_json = json_set(analysis_json, '$.eyes', json(?))
      WHERE media_id = ? AND version = ? AND error IS NULL
    `).run(JSON.stringify({ v: EYE_CONTACT_VERSION, error: String(message).slice(0, 120) }), mediaId, AUTO_PICK_ANALYSIS_VERSION);
  }

  /** Not analysed yet, or analysed before colour signatures or eyes existed. */
  needsWork(mediaId) {
    return !this.has(mediaId) || this.needsColor(mediaId) || this.needsEyes(mediaId);
  }

  saveColor(mediaId, color) {
    this.db.prepare(`
      UPDATE auto_pick_analysis SET analysis_json = json_set(analysis_json, '$.color', json(?))
      WHERE media_id = ? AND version = ? AND error IS NULL
    `).run(JSON.stringify(color), mediaId, AUTO_PICK_ANALYSIS_VERSION);
  }

  save(mediaId, analysis) {
    this.#put(mediaId, JSON.stringify(analysis), null);
  }

  saveError(mediaId, message) {
    this.#put(mediaId, null, String(message).slice(0, 300));
  }

  #put(mediaId, json, error) {
    this.db.prepare(`
      INSERT INTO auto_pick_analysis (media_id, version, analysis_json, error, analyzed_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(media_id) DO UPDATE SET version = excluded.version, analysis_json = excluded.analysis_json,
        error = excluded.error, analyzed_at = excluded.analyzed_at
    `).run(mediaId, AUTO_PICK_ANALYSIS_VERSION, json, error, new Date().toISOString());
  }

  count() {
    const row = this.db.prepare(`
      SELECT COUNT(*) AS total, SUM(CASE WHEN error IS NULL THEN 0 ELSE 1 END) AS failed,
        SUM(CASE WHEN error IS NULL AND json_extract(analysis_json, '$.color') IS NULL THEN 1 ELSE 0 END) AS colorPending,
        SUM(CASE WHEN error IS NULL AND json_array_length(analysis_json, '$.faces') > 0
          AND COALESCE(json_extract(analysis_json, '$.eyes.v'), 0) < ? THEN 1 ELSE 0 END) AS eyesPending
      FROM auto_pick_analysis WHERE version = ?
    `).get(EYE_CONTACT_VERSION, AUTO_PICK_ANALYSIS_VERSION);
    return {
      analyzed: Number(row.total), failed: Number(row.failed ?? 0), colorPending: Number(row.colorPending ?? 0),
      eyesPending: Number(row.eyesPending ?? 0),
    };
  }

  close() { this.db.close(); }
}

function laplacianSharpness(pixels, width, height) {
  if (width < 9 || height < 8) return null;
  return featureFromGrayscale(pixels, width, height).sharpness;
}

function cropGray(pixels, width, height, box) {
  const x0 = Math.max(0, Math.floor(box.x * width));
  const y0 = Math.max(0, Math.floor(box.y * height));
  const x1 = Math.min(width, Math.ceil((box.x + box.width) * width));
  const y1 = Math.min(height, Math.ceil((box.y + box.height) * height));
  const cropWidth = x1 - x0;
  const cropHeight = y1 - y0;
  if (cropWidth < 16 || cropHeight < 16) return null;
  const out = new Uint8Array(cropWidth * cropHeight);
  for (let y = 0; y < cropHeight; y += 1) {
    out.set(pixels.subarray((y0 + y) * width + x0, (y0 + y) * width + x1), y * cropWidth);
  }
  return { pixels: out, width: cropWidth, height: cropHeight };
}

function expand(box, factor) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const width = box.width * factor;
  const height = box.height * factor;
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

// Area-average down to 64x64 for a perceptual hash comparable across a burst.
function downsample(pixels, width, height, edge = 64) {
  const out = new Uint8Array(edge * edge);
  for (let y = 0; y < edge; y += 1) {
    for (let x = 0; x < edge; x += 1) {
      const sx0 = Math.floor((x * width) / edge);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * width) / edge));
      const sy0 = Math.floor((y * height) / edge);
      const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * height) / edge));
      let sum = 0;
      let count = 0;
      for (let yy = sy0; yy < sy1; yy += 1) {
        for (let xx = sx0; xx < sx1; xx += 1) {
          sum += pixels[yy * width + xx];
          count += 1;
        }
      }
      out[y * edge + x] = Math.round(sum / count);
    }
  }
  return out;
}

function maskStats(pixels, edge = MASK_EDGE) {
  let on = 0;
  let minX = edge;
  let minY = edge;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < edge; y += 1) {
    for (let x = 0; x < edge; x += 1) {
      if (pixels[y * edge + x] < 128) continue;
      on += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!on) return { coverage: 0, box: null };
  return {
    coverage: on / (edge * edge),
    box: { x: minX / edge, y: minY / edge, width: (maxX - minX + 1) / edge, height: (maxY - minY + 1) / edge },
  };
}

const round4 = (value) => Math.round(value * 10_000) / 10_000;

// Hue bin (0–11) weighted by saturation for coloured pixels, else one of three
// neutral bins (dark / mid / light). Matches COLOR_BINS in auto-pick-score.js.
function addPixel(histogram, r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const value = max / 255;
  const saturation = max ? (max - min) / max : 0;
  if (saturation >= 0.2 && value > 0.12) {
    let hue;
    if (max === r) hue = ((g - b) / (max - min) + 6) % 6;
    else if (max === g) hue = (b - r) / (max - min) + 2;
    else hue = (r - g) / (max - min) + 4;
    histogram[Math.floor((hue / 6) * 12) % 12] += saturation;
    histogram[12 + Math.min(2, Math.floor(value * 3))] += 1 - saturation;
  } else {
    histogram[12 + Math.min(2, Math.floor(value * 3))] += 1;
  }
}

function normalized(histogram, count) {
  const total = histogram.reduce((sum, value) => sum + value, 0);
  if (count < 24 || !total) return null;
  return histogram.map((value) => Math.round((value / total) * 1000) / 1000);
}

/**
 * Colour signature of an RGB proxy (rgb24, width × height): the background
 * (outside the person) and the clothing (the person box below the face). Uses
 * the stored analysis for the boxes, so older analyses can gain it cheaply.
 */
export function colorSignature(pixels, width, height, analysis) {
  const face = analysis?.faces?.[0] ?? null;
  let box = analysis?.person?.box ?? null;
  if (!box) {
    const points = (analysis?.bodies ?? []).flatMap((body) => Object.values(body.joints ?? {})).filter((joint) => joint.confidence >= 0.3);
    if (points.length >= 3) {
      const xs = points.map((point) => point.x);
      const ys = points.map((point) => point.y);
      box = expand({ x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }, 1.2);
    }
  }
  // Clothing starts under the chin when the face is inside the person box.
  const outfitTop = box && face && face.x + face.width / 2 >= box.x && face.x + face.width / 2 <= box.x + box.width
    ? Math.max(box.y, face.y + face.height * 1.15) : box?.y;
  const personCovers = box && box.width * box.height > 0.85;
  const scene = new Array(COLOR_BINS).fill(0);
  const outfit = new Array(COLOR_BINS).fill(0);
  let sceneCount = 0;
  let outfitCount = 0;
  for (let y = 0; y < height; y += 1) {
    const ny = (y + 0.5) / height;
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5) / width;
      const offset = (y * width + x) * 3;
      const inside = box && nx >= box.x && nx <= box.x + box.width && ny >= box.y && ny <= box.y + box.height;
      if (inside && ny >= outfitTop) {
        addPixel(outfit, pixels[offset], pixels[offset + 1], pixels[offset + 2]);
        outfitCount += 1;
      }
      if (!inside || personCovers) {
        addPixel(scene, pixels[offset], pixels[offset + 1], pixels[offset + 2]);
        sceneCount += 1;
      }
    }
  }
  return {
    v: COLOR_SIGNATURE_VERSION,
    scene: normalized(scene, sceneCount),
    outfit: box ? normalized(outfit, outfitCount) : null,
  };
}

/** Width and height of the colour proxy for an image of the given size. */
export function colorProxySize(width, height) {
  const scale = COLOR_EDGE / Math.max(width || 1, height || 1);
  return [Math.max(8, Math.round((width || COLOR_EDGE) * scale)), Math.max(8, Math.round((height || COLOR_EDGE) * scale))];
}

/**
 * Raw analysis of one image file. `detect(imagePath, maskPath)` is the Vision
 * helper (faces, body joints, person mask); `gray(imagePath, w, h)` returns
 * 8-bit grayscale pixels.
 */
// eyesImage(task): optional; runs task(path) with a larger copy of the same
// picture. Only photos with faces use it: Vision runs once more there to
// measure head pose and eyes on a big crop of each face.
export async function analyzeImage(imagePath, { detect, gray, rgb = null, workRoot, eyesImage = null }) {
  await mkdir(workRoot, { recursive: true });
  const maskPath = path.join(workRoot, `.${randomUUID()}-person.png`);
  try {
    const detected = await detect(imagePath, maskPath);
    if (eyesImage && detected.faces.length) {
      try {
        const sharper = await eyesImage((eyesPath) => detect(imagePath, null, eyesPath));
        if (sharper?.faces?.length === detected.faces.length) {
          detected.faces = sharper.faces;
          detected.eyesMeasuredLarge = true;
        }
      } catch { /* keep the measurement from the analysis image */ }
    } else {
      detected.eyesMeasuredLarge = false;
    }
    const scale = ANALYSIS_EDGE / Math.max(detected.width, detected.height);
    const width = Math.max(16, Math.round(detected.width * scale));
    const height = Math.max(16, Math.round(detected.height * scale));
    const pixels = await gray(imagePath, width, height);
    const global = featureFromGrayscale(pixels, width, height);
    const faces = [...detected.faces].sort((left, right) => right.width * right.height - left.width * left.height).slice(0, 3);
    let subject = null;
    if (faces[0]) {
      const crop = cropGray(pixels, width, height, expand(faces[0], 1.4));
      if (crop) subject = { kind: 'face', sharpness: laplacianSharpness(crop.pixels, crop.width, crop.height) };
    }
    const bodies = detected.bodies.slice(0, 4);
    if (!subject && bodies.length) {
      const points = bodies.flatMap((body) => Object.values(body.joints)).filter((joint) => joint.confidence >= 0.3);
      if (points.length >= 3) {
        const xs = points.map((point) => point.x);
        const ys = points.map((point) => point.y);
        const box = expand({ x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }, 1.15);
        const crop = cropGray(pixels, width, height, box);
        if (crop) subject = { kind: 'body', sharpness: laplacianSharpness(crop.pixels, crop.width, crop.height) };
      }
    }
    let person = null;
    if (detected.personMaskPath) {
      person = maskStats(await gray(detected.personMaskPath, MASK_EDGE, MASK_EDGE));
      if (!subject && person.box && person.coverage >= 0.15) {
        const crop = cropGray(pixels, width, height, person.box);
        if (crop) subject = { kind: 'person', sharpness: laplacianSharpness(crop.pixels, crop.width, crop.height) };
      }
    }
    const pHash = featureFromGrayscale(downsample(pixels, width, height), 64, 64).pHash;
    const result = {
      version: AUTO_PICK_ANALYSIS_VERSION,
      width: detected.width,
      height: detected.height,
      global: {
        sharpness: round4(global.sharpness), meanLuma: round4(global.meanLuma), lumaStdDev: round4(global.lumaStdDev),
        darkClip: round4(global.darkClipFraction), brightClip: round4(global.brightClipFraction), pHash,
      },
      subject: subject && Number.isFinite(subject.sharpness) ? { ...subject, sharpness: round4(subject.sharpness) } : null,
      faces: faces.map((face) => ({
        x: round4(face.x), y: round4(face.y), width: round4(face.width), height: round4(face.height), confidence: round4(face.confidence),
        ...(Number.isFinite(face.yaw) ? { yaw: round4(face.yaw) } : {}),
        ...(Number.isFinite(face.pitch) ? { pitch: round4(face.pitch) } : {}),
        ...(Number.isFinite(face.roll) ? { roll: round4(face.roll) } : {}),
        ...(Array.isArray(face.eyes) && face.eyes.length
          ? { eyes: face.eyes.map((eye) => ({ dx: round4(eye.dx), dy: round4(eye.dy), open: round4(eye.open) })) } : {}),
        ...(Number.isFinite(face.eyePixels) ? { eyePixels: Math.round(face.eyePixels) } : {}),
      })),
      // Head pose and eyes are in the faces above; large: measured on the
      // bigger image (eyesImage), false when only the analysis image was used.
      eyes: { v: EYE_CONTACT_VERSION, large: Boolean(detected.eyesMeasuredLarge) },
      bodies: bodies.map((body) => ({ joints: Object.fromEntries(Object.entries(body.joints).map(([name, joint]) => [name, { x: round4(joint.x), y: round4(joint.y), confidence: round4(joint.confidence) }])) })),
      person: person ? { coverage: round4(person.coverage), box: person.box && Object.fromEntries(Object.entries(person.box).map(([key, value]) => [key, round4(value)])) } : null,
    };
    if (rgb) {
      const [colorWidth, colorHeight] = colorProxySize(detected.width, detected.height);
      result.color = colorSignature(await rgb(imagePath, colorWidth, colorHeight), colorWidth, colorHeight, result);
    }
    return result;
  } finally {
    await rm(maskPath, { force: true });
  }
}

export function ffmpegGray(ffmpegPath) {
  return async (imagePath, width, height) => {
    const { stdout } = await execFileAsync(ffmpegPath, [
      '-v', 'error', '-i', imagePath, '-vf', `scale=${width}:${height}:flags=area,format=gray`,
      '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
    ], { encoding: 'buffer', maxBuffer: width * height * 2, timeout: 60_000 });
    if (stdout.length !== width * height) throw new Error(`Unexpected grayscale size ${stdout.length}`);
    return stdout;
  };
}

export function ffmpegRgb(ffmpegPath) {
  return async (imagePath, width, height) => {
    const { stdout } = await execFileAsync(ffmpegPath, [
      '-v', 'error', '-i', imagePath, '-vf', `scale=${width}:${height}:flags=area,format=rgb24`,
      '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
    ], { encoding: 'buffer', maxBuffer: width * height * 6, timeout: 60_000 });
    if (stdout.length !== width * height * 3) throw new Error(`Unexpected RGB size ${stdout.length}`);
    return stdout;
  };
}

/**
 * Burst groups for scoring: shot close in time with the same camera (the
 * existing metadata rule), then split where consecutive frames stop looking
 * alike. Returns arrays of primary mediaIds.
 */
export function autoPickBursts(photos, analyses, { maximumHammingDistance = 14 } = {}) {
  const candidates = groupBurstCandidates(photos);
  const groups = [];
  for (const group of candidates.groups) {
    let segment = [];
    let previousHash = null;
    const flush = () => {
      if (segment.length >= 2) groups.push(segment);
      segment = [];
    };
    for (const capture of group.captures) {
      const hash = analyses.get(capture.primaryMediaId)?.global?.pHash;
      if (!hash) {
        flush();
        previousHash = null;
        continue;
      }
      if (previousHash && hammingDistance(previousHash, hash) > maximumHammingDistance) flush();
      segment.push(capture.primaryMediaId);
      previousHash = hash;
    }
    flush();
  }
  return groups;
}

/** One photo per capture (RAW preferred over its JPEG twin), videos left out. */
export function primaryCaptures(photos) {
  const byCapture = new Map();
  for (const photo of photos) {
    if (photo.mediaType === 'video') continue;
    const key = photo.captureGroupId || photo.id;
    const current = byCapture.get(key);
    if (!current || (current.mediaType !== 'raw' && photo.mediaType === 'raw')) byCapture.set(key, photo);
  }
  return [...byCapture.values()];
}

/**
 * Background analyser. Works only while `canRun()` says the Mac is otherwise
 * idle and the library is online; requested folders go first, then the whole
 * library newest folder first. One photo at a time with a short pause.
 */
export class AutoPickAnalyzer {
  constructor({ store, catalog, excludedIds = () => [], analyzeMedia, analyzeColor = null, canRun = async () => true, pauseMs = 150, batch = 400 }) {
    this.store = store;
    this.catalog = catalog;
    this.excludedIds = excludedIds;
    this.analyzeMedia = analyzeMedia;
    // Adds the colour signature to photos analysed before it existed.
    this.analyzeColor = analyzeColor;
    this.canRun = canRun;
    this.pauseMs = pauseMs;
    this.batch = batch;
    this.priority = [];
    this.loop = null;
    this.stopping = false;
    this.current = null;
    this.lastError = null;
    this.libraryDone = false;
    this.cursor = 0;
  }

  get running() { return Boolean(this.loop); }

  prioritize(mediaIds) {
    const pending = mediaIds.filter((id) => this.#needsWork(id));
    this.priority = [...new Set([...pending, ...this.priority])];
    this.libraryDone = false;
    this.kick();
    return pending.length;
  }

  #needsWork(mediaId) {
    return this.analyzeColor ? this.store.needsWork(mediaId) : !this.store.has(mediaId) || Boolean(this.store.needsEyes?.(mediaId));
  }

  kick() {
    if (this.loop || this.stopping || !this.store.enabled) return false;
    this.loop = this.run().finally(() => { this.loop = null; });
    return true;
  }

  // Walks the library in catalog order (newest folder first) with a cursor, so
  // each step does not re-check everything already analysed. Reaching the end
  // marks the pass done; rescan() starts over to pick up newly imported photos.
  #nextFromLibrary() {
    if (this.libraryDone) return null;
    const excluded = this.excludedIds();
    for (;;) {
      const page = this.catalog.list({ offset: this.cursor, limit: this.batch, excludeIds: excluded });
      const next = primaryCaptures(page.photos).find((photo) => this.#needsWork(photo.id));
      if (next) return next.id;
      if (!page.hasMore) {
        this.libraryDone = true;
        this.cursor = 0;
        return null;
      }
      this.cursor += this.batch;
    }
  }

  rescan() {
    this.libraryDone = false;
    this.cursor = 0;
    return this.kick();
  }

  async run() {
    while (!this.stopping && this.store.enabled) {
      if (!await this.canRun()) break;
      let mediaId = null;
      while (this.priority.length && !mediaId) {
        const id = this.priority.shift();
        if (this.#needsWork(id)) mediaId = id;
      }
      mediaId ??= this.#nextFromLibrary();
      if (!mediaId) break;
      const item = this.catalog.get(mediaId);
      if (!item || item.mediaType === 'video') {
        this.store.saveError(mediaId, 'not an analysable photo');
        continue;
      }
      this.current = { mediaId, name: item.name, folder: item.folder };
      let eyesPass = false;
      try {
        if (this.store.has(mediaId) && this.analyzeColor && this.store.needsColor(mediaId)) {
          const analysis = this.store.getMany([mediaId]).get(mediaId)?.analysis;
          this.store.saveColor(mediaId, await this.analyzeColor(item, analysis));
        } else {
          // New photos, and faces analysed before head pose and eyes were
          // recorded: a full pass (it also refreshes the colour signature).
          eyesPass = this.store.has(mediaId);
          this.store.save(mediaId, await this.analyzeMedia(item));
          // Never pick the same photo again for a measurement it cannot give.
          if (this.store.needsEyes(mediaId)) this.store.saveEyesError(mediaId, 'eye measurement unavailable');
        }
      } catch (error) {
        if (error?.retryable) {
          this.lastError = error.message;
          this.priority.unshift(mediaId);
          break;
        }
        this.lastError = `${item.name}: ${error.message}`;
        // A failed colour pass keeps the analysis and is not retried endlessly.
        if (eyesPass) this.store.saveEyesError(mediaId, error.message);
        else if (this.store.has(mediaId)) this.store.saveColor(mediaId, { v: COLOR_SIGNATURE_VERSION, scene: null, outfit: null, error: error.message.slice(0, 120) });
        else this.store.saveError(mediaId, error.message);
      } finally {
        this.current = null;
      }
      if (this.pauseMs) await new Promise((resolve) => setTimeout(resolve, this.pauseMs));
    }
  }

  async stop() {
    this.stopping = true;
    await this.loop;
  }
}
