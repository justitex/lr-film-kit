import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildPortraitRegions, normalizeBodies, normalizeSkinAreas } from '../public/portrait-regions.js';
import { PORTRAIT_REFERENCE_EDGE, portraitSpatialSigma } from '../public/portrait-smoothing-math.js';

export { portraitSpatialSigma } from '../public/portrait-smoothing-math.js';

const execFileAsync = promisify(execFile);
const DETECTOR_VERSION = 3;
const MAX_FACES = 8;
const DEFAULT_FACE_CACHE_ENTRIES = 20_000;

export class PortraitSmoothingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PortraitSmoothingError';
  }
}

function validFace(face) {
  const values = ['x', 'y', 'width', 'height'].map((field) => Number(face?.[field]));
  return values.every(Number.isFinite)
    && values[0] >= 0 && values[1] >= 0 && values[2] > 0 && values[3] > 0
    && values[0] + values[2] <= 1.001 && values[1] + values[3] <= 1.001;
}

export function normalizeFaces(input) {
  if (!Array.isArray(input)) return [];
  const angle = (value) => (value !== null && value !== undefined && Number.isFinite(Number(value))
    && Math.abs(Number(value)) <= 180 ? Number(value) : null);
  return input.filter(validFace).slice(0, MAX_FACES).map((face) => {
    const pose = Object.fromEntries(['yaw', 'pitch', 'roll']
      .map((key) => [key, angle(face[key])]).filter(([, value]) => value !== null));
    // Head pose and eyes (Vision helper v2) are kept when present; 看鏡頭 in
    // 自動精選 reads them, the smoothing masks only use the box.
    const eyes = Array.isArray(face.eyes) ? face.eyes.slice(0, 2)
      .filter((eye) => ['dx', 'dy', 'open'].every((key) => Number.isFinite(Number(eye?.[key]))))
      .map((eye) => ({ dx: Number(eye.dx), dy: Number(eye.dy), open: Number(eye.open) })) : [];
    return {
      x: Number(face.x), y: Number(face.y), width: Number(face.width), height: Number(face.height),
      confidence: Number.isFinite(Number(face.confidence)) ? Number(face.confidence) : null,
      ...pose,
      ...(eyes.length ? { eyes } : {}),
      ...(Number.isFinite(Number(face.eyePixels)) && face.eyePixels !== null ? { eyePixels: Number(face.eyePixels) } : {}),
    };
  });
}

function ellipseExpression({ cx, cy, rx, ry }) {
  const distance = `(((X/W-${cx.toFixed(7)})/${rx.toFixed(7)})^2+((Y/H-${cy.toFixed(7)})/${ry.toFixed(7)})^2)`;
  return `clip((1-${distance})/0.22,0,1)`;
}

function segmentExpression({ x1, y1, x2, y2, radius }) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = Math.max(1e-7, dx * dx + dy * dy);
  const projection = `clip(((X/W-${x1.toFixed(7)})*${dx.toFixed(7)}+(Y/H-${y1.toFixed(7)})*${dy.toFixed(7)})/${lengthSquared.toFixed(8)},0,1)`;
  const distance = `sqrt(((X/W-(${x1.toFixed(7)}+${dx.toFixed(7)}*${projection}))/${radius.toFixed(7)})^2+((Y/H-(${y1.toFixed(7)}+${dy.toFixed(7)}*${projection}))/${radius.toFixed(7)})^2)`;
  return `clip((1-${distance})/0.28,0,1)`;
}

export function portraitFilterGraph(
  facesInput,
  amountInput,
  {
    bodies = [], areas = ['face'], width = PORTRAIT_REFERENCE_EDGE, height = 0, personMask = false,
  } = {},
) {
  const faces = normalizeFaces(facesInput);
  const amount = Math.min(100, Math.max(0, Number(amountInput) || 0));
  if (amount === 0) return null;
  const regions = buildPortraitRegions(faces, bodies, normalizeSkinAreas(areas));
  const regionExpressions = [
    ...regions.ellipses.map(ellipseExpression),
    ...regions.segments.map(segmentExpression),
  ];
  if (regionExpressions.length === 0) return null;
  const regionMask = regionExpressions.reduce((left, right) => `max(${left},${right})`);
  const exclusionExpressions = regions.exclusions.map(ellipseExpression);
  const exclusionMask = exclusionExpressions.length
    ? `(1-${exclusionExpressions.reduce((left, right) => `max(${left},${right})`)})`
    : '1';
  // YCbCr bounds cover a deliberately broad range of light and dark skin.
  // The face ellipse prevents similarly coloured walls/clothes from changing;
  // bilateral filtering and the luma floor retain eyes, hair and hard edges.
  const opacity = (0.72 * amount / 100).toFixed(5);
  const mask = `255*${opacity}*${regionMask}*${exclusionMask}*between(cb(X,Y),72,145)*between(cr(X,Y),120,190)*gt(lum(X,Y),42)`;
  const quoted = `'${mask}'`;
  const sigmaS = portraitSpatialSigma(amount, width, height).toFixed(2);
  const sigmaR = (0.045 + amount * 0.00055).toFixed(4);
  const geometryMask = `[portrait_mask_source]geq=lum=${quoted}:cb='128':cr='128'`;
  const maskGraph = personMask
    ? `${geometryMask}[portrait_geometry_mask];`
      + `[1:v]scale=${Math.round(Number(width))}:${Math.round(Number(height))}:flags=bilinear,format=gray[portrait_person_mask];`
      + '[portrait_geometry_mask][portrait_person_mask]blend=all_mode=multiply[portrait_mask];'
    : `${geometryMask}[portrait_mask];`;
  return `[0:v]format=yuv444p,split=3[portrait_original][portrait_source][portrait_mask_source];`
    + `[portrait_source]bilateral=sigmaS=${sigmaS}:sigmaR=${sigmaR}[portrait_smooth];`
    + maskGraph
    + '[portrait_original][portrait_smooth][portrait_mask]maskedmerge,format=yuv420p[portrait_out]';
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function prunePortraitFaceCache(directory, maxEntries = DEFAULT_FACE_CACHE_ENTRIES) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 0) throw new TypeError('maxEntries must be a non-negative integer');
  let entries;
  try {
    entries = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.'));
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  if (entries.length <= maxEntries) return 0;
  const files = await Promise.all(entries.map(async (entry) => {
    const filePath = path.join(directory, entry.name);
    const fileStat = await stat(filePath);
    return { filePath, mtimeMs: fileStat.mtimeMs };
  }));
  files.sort((left, right) => left.mtimeMs - right.mtimeMs || left.filePath.localeCompare(right.filePath));
  const expired = files.slice(0, files.length - maxEntries);
  await Promise.all(expired.flatMap(({ filePath }) => [
    rm(filePath, { force: true }),
    rm(filePath.replace(/\.json$/u, '-person.png'), { force: true }),
  ]));
  return expired.length;
}

export class PortraitSmoother {
  constructor({
    projectRoot, dataRoot, cacheRoot = dataRoot, ffmpegPath = '/opt/homebrew/bin/ffmpeg', runner = execFileAsync,
    maxFaceCacheEntries = DEFAULT_FACE_CACHE_ENTRIES,
  }) {
    this.detectorSource = path.join(projectRoot, 'scripts', 'vision-face-detect.swift');
    this.toolRoot = path.join(dataRoot, 'portrait-tools');
    this.detectorPath = path.join(this.toolRoot, 'vision-face-detect');
    this.moduleCacheRoot = path.join(this.toolRoot, 'swift-module-cache');
    this.faceCacheRoot = path.join(cacheRoot, 'portrait-faces');
    this.ffmpegPath = ffmpegPath;
    this.runner = runner;
    this.maxFaceCacheEntries = maxFaceCacheEntries;
    this.detectorBuild = null;
    this.inFlight = new Map();
    this.faceCachePrune = null;
    this.lastFaceCachePruneAt = 0;
  }

  scheduleFaceCachePrune() {
    const now = Date.now();
    if (this.faceCachePrune || now - this.lastFaceCachePruneAt < 60_000) return;
    this.lastFaceCachePruneAt = now;
    this.faceCachePrune = prunePortraitFaceCache(this.faceCacheRoot, this.maxFaceCacheEntries)
      .catch(() => 0)
      .finally(() => { this.faceCachePrune = null; });
  }

  async ensureDetector() {
    if (this.detectorBuild) return this.detectorBuild;
    this.detectorBuild = (async () => {
      const sourceStat = await stat(this.detectorSource);
      try {
        const binaryStat = await stat(this.detectorPath);
        if (binaryStat.isFile() && binaryStat.size > 0 && binaryStat.mtimeMs >= sourceStat.mtimeMs) {
          return this.detectorPath;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await Promise.all([
        mkdir(this.toolRoot, { recursive: true }),
        mkdir(this.moduleCacheRoot, { recursive: true }),
      ]);
      const temporary = path.join(this.toolRoot, `.vision-face-detect-${randomUUID()}`);
      try {
        await this.runner('/usr/bin/xcrun', [
          'swiftc', '-module-cache-path', this.moduleCacheRoot,
          this.detectorSource, '-O', '-o', temporary,
        ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 2 * 60_000 });
        await rename(temporary, this.detectorPath);
      } finally {
        await rm(temporary, { force: true });
      }
      return this.detectorPath;
    })();
    try {
      return await this.detectorBuild;
    } catch (error) {
      this.detectorBuild = null;
      throw new PortraitSmoothingError(`無法準備本機人物偵測器：${error.message}`);
    }
  }

  async runDetector(imagePath, { personMaskPath = null, eyesImagePath = null } = {}) {
    const detector = await this.ensureDetector();
    let stdout;
    try {
      const args = personMaskPath ? [imagePath, personMaskPath] : [imagePath];
      if (eyesImagePath) args.push('--eyes', eyesImagePath);
      ({ stdout } = await this.runner(detector, args, {
        encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 60_000,
      }));
    } catch (error) {
      throw new PortraitSmoothingError(`人物偵測失敗：${error.stderr?.trim() || error.message}`);
    }
    let result;
    try {
      result = JSON.parse(stdout);
    } catch {
      throw new PortraitSmoothingError('人物偵測器回傳了無效資料');
    }
    return {
      width: Number(result.width), height: Number(result.height),
      faces: normalizeFaces(result.faces), bodies: normalizeBodies(result.bodies),
      personMaskPath: result.hasPersonMask && personMaskPath ? personMaskPath : null,
    };
  }

  async detectFaces(imagePath, { cache = true, personMask = true } = {}) {
    await mkdir(this.faceCacheRoot, { recursive: true });
    if (!cache) {
      const temporaryMask = personMask
        ? path.join(this.faceCacheRoot, `.person-${randomUUID()}.png`)
        : null;
      try {
        const detected = await this.runDetector(imagePath, { personMaskPath: temporaryMask });
        return { ...detected, temporaryPersonMask: Boolean(detected.personMaskPath) };
      } catch (error) {
        if (temporaryMask) await rm(temporaryMask, { force: true });
        throw error;
      }
    }
    const digest = await sha256File(imagePath);
    const key = `${digest}-v${DETECTOR_VERSION}`;
    if (this.inFlight.has(key)) return this.inFlight.get(key);
    const work = (async () => {
      const cached = path.join(this.faceCacheRoot, `${key}.json`);
      const personMaskPath = path.join(this.faceCacheRoot, `${key}-person.png`);
      try {
        const result = JSON.parse(await readFile(cached, 'utf8'));
        if (result.hasPersonMask) await stat(personMaskPath);
        return {
          width: Number(result.width), height: Number(result.height),
          faces: normalizeFaces(result.faces), bodies: normalizeBodies(result.bodies),
          personMaskPath: result.hasPersonMask ? personMaskPath : null,
        };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const token = randomUUID();
      const temporary = path.join(this.faceCacheRoot, `.${token}.json`);
      const temporaryMask = personMask ? path.join(this.faceCacheRoot, `.${token}-person.png`) : null;
      try {
        const result = await this.runDetector(imagePath, { personMaskPath: temporaryMask });
        const stored = {
          width: result.width, height: result.height,
          faces: result.faces, bodies: result.bodies,
          hasPersonMask: Boolean(result.personMaskPath),
        };
        await writeFile(temporary, `${JSON.stringify(stored)}\n`, { flag: 'wx' });
        if (result.personMaskPath) await rename(temporaryMask, personMaskPath);
        await rename(temporary, cached);
        this.scheduleFaceCachePrune();
        return { ...result, personMaskPath: stored.hasPersonMask ? personMaskPath : null };
      } finally {
        await Promise.allSettled([
          rm(temporary, { force: true }),
          temporaryMask ? rm(temporaryMask, { force: true }) : Promise.resolve(),
        ]);
      }
    })();
    this.inFlight.set(key, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(key);
    }
  }

  async smoothJpeg(input, amountInput, areasInput = ['face']) {
    const amount = Math.min(100, Math.max(0, Number(amountInput) || 0));
    const areas = normalizeSkinAreas(areasInput);
    if (amount === 0 || areas.length === 0) return { applied: false, faces: [], bodies: [] };
    const detected = await this.detectFaces(input, { cache: false, personMask: true });
    const graph = portraitFilterGraph(detected.faces, amount, {
      bodies: detected.bodies, areas, width: detected.width, height: detected.height,
      personMask: Boolean(detected.personMaskPath),
    });
    if (!graph) {
      if (detected.temporaryPersonMask && detected.personMaskPath) {
        await rm(detected.personMaskPath, { force: true });
      }
      return { applied: false, faces: detected.faces, bodies: detected.bodies };
    }
    const temporary = path.join(path.dirname(input), `.${path.basename(input)}-${randomUUID()}-portrait.jpg`);
    try {
      await this.runner(this.ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
        ...(detected.personMaskPath ? ['-i', detected.personMaskPath] : []),
        '-filter_complex', graph, '-map', '[portrait_out]', '-frames:v', '1', '-q:v', '2', temporary,
      ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 5 * 60_000 });
      const result = await stat(temporary);
      if (!result.isFile() || result.size === 0) throw new Error('ffmpeg produced an empty portrait preview');
      await rename(temporary, input);
      return { applied: true, faces: detected.faces, bodies: detected.bodies };
    } catch (error) {
      throw new PortraitSmoothingError(`人物磨皮失敗：${error.stderr?.trim() || error.message}`);
    } finally {
      await Promise.allSettled([
        rm(temporary, { force: true }),
        detected.temporaryPersonMask && detected.personMaskPath
          ? rm(detected.personMaskPath, { force: true })
          : Promise.resolve(),
      ]);
    }
  }
}
