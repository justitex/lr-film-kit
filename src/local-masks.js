// AI 局部遮罩 (D-108)：在 Mac 上用 Apple Vision 偵測人物／主體，沿照片邊緣修整，
// 再把遮罩內的調整合成到成品 JPEG。偵測都在本機進行，不上傳；只讀輸入影像。
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import {
  activeLocalMasks, boxBlur, clarityRadius, composeMaskParts, detectorKind, FACE_PARTS, finishWeights, isAiComponent,
  LOCAL_ADJUST_FIELDS, LOCAL_MASK_KINDS, LOCAL_MASK_VERSION, MASK_EMPTY_COVERAGE, outputMapping, refineMask, resampleMask, rgbLuma, weightCoverage,
} from '../public/local-adjust.js';
import { renderedImageSize } from '../public/geometry-tools.js';
import { detectSky } from './sky-mask.js';

const execFileAsync = promisify(execFile);
export const PREVIEW_MASK_EDGE = 1600;
export const RENDER_MASK_EDGE = 2048;

export class LocalMaskError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LocalMaskError';
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

/** Width and height from a JPEG's SOF marker. */
export function jpegSize(buffer) {
  let offset = 2;
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new LocalMaskError('不是 JPEG 檔');
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const length = buffer.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  throw new LocalMaskError('讀不到 JPEG 尺寸');
}

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/** 8-bit grayscale PNG (for the browser preview). */
export function grayPng(bytes, width, height) {
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rows[y * (width + 1)] = 0;
    Buffer.from(bytes.buffer, bytes.byteOffset + y * width, width).copy(rows, y * (width + 1) + 1);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 0; header[10] = 0; header[11] = 0; header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function runPixelWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./local-adjust-worker.js', import.meta.url), { workerData: payload });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => { if (code !== 0) reject(new LocalMaskError(`遮罩合成中斷（${code}）`)); });
  });
}

/** person, subject, or face:<parts> with known parts in any order. */
export function validDetectorKind(kind) {
  if (Object.hasOwn(LOCAL_MASK_KINDS, kind) && kind !== 'face') return true;
  const match = /^face:([a-z,]+)$/u.exec(kind);
  if (!match) return false;
  const parts = match[1].split(',');
  return parts.length > 0 && parts.every((part) => Object.hasOwn(FACE_PARTS, part));
}

export class LocalMasker {
  constructor({
    projectRoot, dataRoot, cacheRoot = dataRoot, ffmpegPath = '/opt/homebrew/bin/ffmpeg', runner = execFileAsync,
  }) {
    this.toolSource = path.join(projectRoot, 'scripts', 'vision-subject-mask.swift');
    this.toolRoot = path.join(dataRoot, 'portrait-tools');
    this.toolPath = path.join(this.toolRoot, 'vision-subject-mask');
    this.moduleCacheRoot = path.join(this.toolRoot, 'swift-module-cache');
    this.maskCacheRoot = path.join(cacheRoot, 'local-masks');
    this.ffmpegPath = ffmpegPath;
    this.runner = runner;
    this.toolBuild = null;
    this.inFlight = new Map();
  }

  async ensureTool() {
    if (this.toolBuild) return this.toolBuild;
    this.toolBuild = (async () => {
      const sourceStat = await stat(this.toolSource);
      try {
        const binaryStat = await stat(this.toolPath);
        if (binaryStat.isFile() && binaryStat.size > 0 && binaryStat.mtimeMs >= sourceStat.mtimeMs) return this.toolPath;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await Promise.all([mkdir(this.toolRoot, { recursive: true }), mkdir(this.moduleCacheRoot, { recursive: true })]);
      const temporary = path.join(this.toolRoot, `.vision-subject-mask-${randomUUID()}`);
      try {
        await this.runner('/usr/bin/xcrun', [
          'swiftc', '-module-cache-path', this.moduleCacheRoot, this.toolSource, '-O', '-o', temporary,
        ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 3 * 60_000 });
        await rename(temporary, this.toolPath);
      } finally {
        await rm(temporary, { force: true });
      }
      return this.toolPath;
    })();
    try {
      return await this.toolBuild;
    } catch (error) {
      this.toolBuild = null;
      throw new LocalMaskError(`無法準備本機遮罩偵測器：${error.message}`);
    }
  }

  /**
   * Vision mask of `imagePath` at most `maxEdge` wide, refined; plus the small
   * RGB it saw. `pick` {x, y} (0–1) keeps only the person/object there.
   * kind 'none' only returns the RGB (gradient-only masks need it for clarity).
   */
  async detect(imagePath, kind, maxEdge, pick = null) {
    if (kind !== 'none' && !validDetectorKind(kind)) throw new LocalMaskError('不支援的遮罩種類');
    const tool = await this.ensureTool();
    await mkdir(this.maskCacheRoot, { recursive: true });
    const token = randomUUID();
    const rgbPath = path.join(this.maskCacheRoot, `.${token}.rgb`);
    const maskPath = path.join(this.maskCacheRoot, `.${token}.gray`);
    try {
      let stdout;
      try {
        const pickArgs = pick ? [String(pick.x), String(pick.y)] : [];
        ({ stdout } = await this.runner(tool, [imagePath, kind, String(maxEdge), rgbPath, maskPath, ...pickArgs], {
          encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 2 * 60_000,
        }));
      } catch (error) {
        throw new LocalMaskError(`遮罩偵測失敗：${error.stderr?.trim() || error.message}`);
      }
      const info = JSON.parse(stdout);
      const width = Number(info.width);
      const height = Number(info.height);
      const [rgb, detected] = await Promise.all([readFile(rgbPath), readFile(maskPath)]);
      if (rgb.length !== width * height * 3 || detected.length !== width * height) throw new LocalMaskError('遮罩偵測器回傳的尺寸不符');
      let rough = detected;
      if (kind === 'sky') {
        // The detector gave the foreground; the sky itself comes from the rules (D-113).
        const sky = detectSky(rgb, info.found ? detected : null, width, height, { pick, labels: info.labels ?? {} });
        rough = sky.mask;
        info.found = sky.found;
      }
      const luma = rgbLuma(rgb, width, height);
      const lumaBytes = new Uint8Array(width * height);
      for (let i = 0; i < lumaBytes.length; i += 1) lumaBytes[i] = Math.round(luma[i] * 255);
      const { mask, coverage } = info.found ? refineMask(rough, lumaBytes, width, height) : { mask: new Uint8Array(width * height), coverage: 0 };
      return {
        // Whole people and subjects under 0.2 % are noise; face parts can be that small.
        width, height, mask, coverage, rgb, luma,
        found: Boolean(info.found) && coverage > (kind.startsWith('face:') ? MASK_EMPTY_COVERAGE : 0.002),
        instances: Number(info.instances) || 0,
      };
    } finally {
      await Promise.allSettled([rm(rgbPath, { force: true }), rm(maskPath, { force: true })]);
    }
  }

  /** Cached mask for the browser preview (computed on the live preview's RAW base). */
  async previewMask(previewPath, kind, pick = null) {
    const digest = await sha256File(previewPath);
    const where = pick ? `-at${Math.round(pick.x * 1000)}x${Math.round(pick.y * 1000)}` : '';
    const key = `${digest.slice(0, 40)}-${kind.replace(/[:,]/gu, '_')}${where}-v${LOCAL_MASK_VERSION}`;
    const cachedMask = path.join(this.maskCacheRoot, `${key}.gray`);
    const cachedInfo = path.join(this.maskCacheRoot, `${key}.json`);
    try {
      const info = JSON.parse(await readFile(cachedInfo, 'utf8'));
      const mask = new Uint8Array(await readFile(cachedMask));
      if (mask.length === info.width * info.height) return { ...info, mask };
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    if (this.inFlight.has(key)) return this.inFlight.get(key);
    const work = (async () => {
      const detected = await this.detect(previewPath, kind, PREVIEW_MASK_EDGE, pick);
      const info = {
        width: detected.width, height: detected.height, coverage: detected.coverage, found: detected.found,
        instances: detected.instances,
      };
      const token = randomUUID();
      await writeFile(path.join(this.maskCacheRoot, `.${token}.gray`), detected.mask);
      await rename(path.join(this.maskCacheRoot, `.${token}.gray`), cachedMask);
      await writeFile(path.join(this.maskCacheRoot, `.${token}.json`), `${JSON.stringify(info)}\n`);
      await rename(path.join(this.maskCacheRoot, `.${token}.json`), cachedInfo);
      return { ...info, mask: detected.mask };
    })();
    this.inFlight.set(key, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /**
   * Applies the recipe's masks to a rendered JPEG in place. AI parts are
   * detected on this very image, so crop, rotation and lens correction line
   * up; picked points and gradients (stored on the uncropped preview base) are
   * mapped through the recipe's geometry (`recipe`, `metadata`).
   */
  async applyJpeg(jpegPath, masks, { recipe = {}, metadata = {} } = {}) {
    const active = activeLocalMasks(masks);
    if (!active.length) return { applied: false, masks: [] };
    const base = renderedImageSize(metadata, 0);
    const baseAspect = base ? base.width / base.height : 1.5;
    const mapping = outputMapping(recipe, baseAspect);
    const detections = new Map();
    const detectOnce = async (kind, pick) => {
      const point = pick ? mapping.toOutput(pick.x, pick.y) : null;
      const inside = point && point.every((value) => value >= 0 && value <= 1);
      const key = point ? `${kind}@${point.map((value) => value.toFixed(4)).join(',')}` : kind;
      if (point && !inside) {
        // The picked point was cropped away: nothing of that part remains.
        if (!detections.has(key)) detections.set(key, null);
        return detections.get(key);
      }
      if (!detections.has(key)) {
        detections.set(key, await this.detect(jpegPath, kind, RENDER_MASK_EDGE, point ? { x: point[0], y: point[1] } : null));
      }
      return detections.get(key);
    };
    for (const mask of active) {
      for (const component of mask.components) if (isAiComponent(component)) await detectOnce(detectorKind(component), component.pick);
    }
    let reference = [...detections.values()].find(Boolean);
    reference ??= await this.detect(jpegPath, 'none', RENDER_MASK_EDGE);
    const gridWidth = reference.width; const gridHeight = reference.height;
    const radius = clarityRadius(gridWidth, gridHeight);
    const blur = { width: gridWidth, height: gridHeight, values: boxBlur(boxBlur(reference.luma, gridWidth, gridHeight, radius), gridWidth, gridHeight, radius) };
    const layers = [];
    const report = [];
    for (const mask of active) {
      const aiWeights = [];
      for (const component of mask.components) {
        if (!isAiComponent(component)) { aiWeights.push(null); continue; }
        const detected = await detectOnce(detectorKind(component), component.pick);
        aiWeights.push(detected?.found
          ? resampleMask(detected.mask, detected.width, detected.height, gridWidth, gridHeight)
          : null);
      }
      const combined = composeMaskParts(mask.components, gridWidth, gridHeight, aiWeights, {
        toBase: mapping.toBase, aspect: baseAspect,
      });
      const weights = finishWeights(combined, gridWidth, gridHeight, { feather: mask.feather, invert: mask.invert });
      const coverage = weightCoverage(weights);
      report.push({ id: mask.id, coverage, found: coverage > MASK_EMPTY_COVERAGE });
      if (coverage <= MASK_EMPTY_COVERAGE) continue;
      layers.push({
        adjust: Object.fromEntries(Object.keys(LOCAL_ADJUST_FIELDS).map((field) => [field, mask[field]])),
        weights, width: gridWidth, height: gridHeight,
      });
    }
    if (!layers.length) return { applied: false, masks: report };

    const { width, height } = jpegSize(await readFile(jpegPath));
    const token = randomUUID();
    const directory = path.dirname(jpegPath);
    const rawPath = path.join(directory, `.${path.basename(jpegPath)}-${token}.rgb`);
    const temporary = path.join(directory, `.${path.basename(jpegPath)}-${token}-masks.jpg`);
    try {
      try {
        await this.runner(this.ffmpegPath, [
          '-hide_banner', '-loglevel', 'error', '-y', '-i', jpegPath,
          '-f', 'rawvideo', '-pix_fmt', 'rgb24', rawPath,
        ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 5 * 60_000 });
        const rgb = await readFile(rawPath);
        if (rgb.length !== width * height * 3) throw new Error('解碼後尺寸不符');
        const result = await runPixelWorker({ rgb, width, height, layers, blur });
        await writeFile(rawPath, Buffer.from(result.rgb.buffer, result.rgb.byteOffset, result.rgb.byteLength));
        await this.runner(this.ffmpegPath, [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-i', rawPath,
          '-frames:v', '1', '-q:v', '2', temporary,
        ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 5 * 60_000 });
        const written = await stat(temporary);
        if (!written.isFile() || written.size === 0) throw new Error('ffmpeg 沒有產生檔案');
        await rename(temporary, jpegPath);
      } catch (error) {
        if (error instanceof LocalMaskError) throw error;
        throw new LocalMaskError(`遮罩合成失敗：${error.stderr?.trim() || error.message}`);
      }
      return { applied: true, masks: report };
    } finally {
      await Promise.allSettled([rm(rawPath, { force: true }), rm(temporary, { force: true })]);
    }
  }
}
