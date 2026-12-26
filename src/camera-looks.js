// Camera Matching DCPs on the server: parsing, the live-preview profile data
// sent to browsers, and the per-render colour layer (white balance channel
// mixer + recipe-specific DCP) handed to RawTherapee. The colour maths itself
// lives in public/color-pipeline.js so the preview and the renders share it.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  colorGradeCube, colorGradeFromRecipe, composeLookTable, composeToneCurve, hasColorAdjustments, hasToneAdjustments, IDENTITY3,
  neutralCalibrationFor, neutralFromLevels, whiteBalance,
} from '../public/color-pipeline.js';

export {
  buildPreviewLut, createLookTransform, PROPHOTO_TO_SRGB, srgbDecode, srgbEncode,
} from '../public/color-pipeline.js';

const TAG = Object.freeze({
  colorMatrix1: 50721,
  colorMatrix2: 50722,
  illuminant1: 50778,
  illuminant2: 50779,
  hueSatMapData1: 50938,
  toneCurve: 50940,
  forwardMatrix1: 50964,
  lookTableDims: 50981,
  lookTableData: 50982,
  lookTableEncoding: 51108,
  baselineExposureOffset: 51109,
});
const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8, 11: 4, 12: 8 };

// Lightroom's Temperature/Tint numbers for these bodies imply a per-camera
// calibration of the camera neutral. Measured on DSC03180.ARW: Lightroom's As
// Shot for Camera FL3 (5950/+26) and Adobe Standard (5600/+21) both need
// reference neutral = (1.092, 1, 0.953) × file neutral. Only the displayed
// numbers depend on it; rendering keeps the camera's own as-shot neutral.
// ILCE-7CM2 was fitted on 7C202919/7C203223 against Lightroom Classic 15.6
// (Camera FL, 6 custom Temperature/Tint exports each): mean CIEDE2000 2.15 →
// 0.82 (D-059).
const ADOBE_NEUTRAL_CALIBRATION = Object.freeze({
  'ILCE-7CR': Object.freeze([1.092, 1, 0.9533]),
  'ILCE-7CM2': Object.freeze([1.05, 1, 0.969]),
});

export function neutralCalibration(model) {
  return ADOBE_NEUTRAL_CALIBRATION[model] ?? [1, 1, 1];
}

export class CameraLookError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CameraLookError';
  }
}

/** Reads the tags LR film needs from a DCP (a TIFF-structured file, magic "IIRC"). */
export function parseDcp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) throw new CameraLookError('DCP 檔案無效');
  const order = buffer.toString('ascii', 0, 2);
  if (order !== 'II' && order !== 'MM') throw new CameraLookError('DCP 檔案無效');
  const little = order === 'II';
  const u16 = (offset) => (little ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset));
  const u32 = (offset) => (little ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset));
  const i32 = (offset) => (little ? buffer.readInt32LE(offset) : buffer.readInt32BE(offset));
  const f32 = (offset) => (little ? buffer.readFloatLE(offset) : buffer.readFloatBE(offset));
  const directory = u32(4);
  const entries = new Map();
  for (let index = 0; index < u16(directory); index += 1) {
    const entry = directory + 2 + index * 12;
    const type = u16(entry + 2);
    const count = u32(entry + 4);
    const size = (TYPE_SIZES[type] ?? 1) * count;
    const offset = size <= 4 ? entry + 8 : u32(entry + 8);
    if (offset + size > buffer.length) throw new CameraLookError('DCP 檔案被截斷');
    entries.set(u16(entry), { type, count, offset });
  }
  const floats = (tag) => {
    const entry = entries.get(tag);
    return entry ? Float32Array.from({ length: entry.count }, (_, index) => f32(entry.offset + index * 4)) : null;
  };
  const longs = (tag) => {
    const entry = entries.get(tag);
    return entry ? Array.from({ length: entry.count }, (_, index) => u32(entry.offset + index * 4)) : null;
  };
  const rationals = (tag) => {
    const entry = entries.get(tag);
    return entry
      ? Array.from({ length: entry.count }, (_, index) => i32(entry.offset + index * 8) / i32(entry.offset + index * 8 + 4))
      : null;
  };
  const short = (tag) => {
    const entry = entries.get(tag);
    return entry ? u16(entry.offset) : null;
  };
  const dims = longs(TAG.lookTableDims);
  const data = floats(TAG.lookTableData);
  let lookTable = null;
  if (dims && data) {
    const [hueDivisions, satDivisions, valDivisions] = dims;
    if (data.length !== hueDivisions * satDivisions * valDivisions * 3) throw new CameraLookError('DCP LookTable 尺寸不符');
    lookTable = {
      hueDivisions,
      satDivisions,
      valDivisions,
      data,
      srgbEncoded: (longs(TAG.lookTableEncoding)?.[0] ?? 0) === 1,
    };
  }
  return {
    baselineExposureOffset: rationals(TAG.baselineExposureOffset)?.[0] ?? 0,
    lookTable,
    lookTableOffset: entries.get(TAG.lookTableData)?.offset ?? null,
    toneCurveOffset: entries.get(TAG.toneCurve)?.offset ?? null,
    littleEndian: little,
    toneCurve: floats(TAG.toneCurve),
    hasHueSatMap: entries.has(TAG.hueSatMapData1),
    colorMatrix1: rationals(TAG.colorMatrix1),
    colorMatrix2: rationals(TAG.colorMatrix2),
    forwardMatrix: rationals(TAG.forwardMatrix1),
    illuminant1: short(TAG.illuminant1),
    illuminant2: short(TAG.illuminant2),
  };
}

/** A copy of a DCP with its LookTable and/or tone curve replaced in place (same sizes). */
export function dcpWithTables(buffer, profile, { lookTable = null, toneCurve = null } = {}) {
  const copy = Buffer.from(buffer);
  const writeFloats = (values, start) => values.forEach((value, index) => {
    if (profile.littleEndian) copy.writeFloatLE(value, start + index * 4);
    else copy.writeFloatBE(value, start + index * 4);
  });
  if (lookTable) {
    if (profile.lookTableOffset === null || lookTable.data.length !== profile.lookTable?.data.length) {
      throw new CameraLookError('這個描述檔沒有可替換的 LookTable');
    }
    writeFloats(lookTable.data, profile.lookTableOffset);
  }
  if (toneCurve) {
    if (profile.toneCurveOffset === null || toneCurve.length !== profile.toneCurve?.length) {
      throw new CameraLookError('這個描述檔沒有可替換的色調曲線');
    }
    writeFloats(toneCurve, profile.toneCurveOffset);
  }
  return copy;
}

/** The Lightroom Basic-panel tone of a recipe. */
export function toneAdjustments(recipe) {
  return {
    contrast: Number(recipe.toneContrast ?? 0),
    highlights: Number(recipe.highlights ?? 0),
    shadows: Number(recipe.shadows ?? 0),
    whites: Number(recipe.whites ?? 0),
    blacks: Number(recipe.blacks ?? 0),
  };
}

/** The colour adjustments of a recipe, in color-pipeline's shape. */
export function colorAdjustments(recipe) {
  return {
    saturation: Number(recipe.saturation ?? 0),
    vibrance: Number(recipe.vibrance ?? 0),
    hue: recipe.hslHue ?? new Array(8).fill(0),
    hslSaturation: recipe.hslSaturation ?? new Array(8).fill(0),
    luminance: recipe.hslLuminance ?? new Array(8).fill(0),
  };
}

/**
 * Applies a recipe's Color Grading to a rendered sRGB JPEG in place with FFmpeg's
 * lut3d (the same maths as the preview's last step). Returns false when the
 * recipe has no grade.
 */
export async function gradeJpeg(jpegPath, recipe, { ffmpegPath, runner = promisify(execFile) }) {
  const grade = colorGradeFromRecipe(recipe);
  if (!grade) return false;
  const directory = path.dirname(jpegPath);
  const id = randomUUID();
  const cube = `.grade-${id}.cube`;
  const output = path.join(directory, `.grade-${id}.jpg`);
  try {
    await writeFile(path.join(directory, cube), colorGradeCube(grade), { flag: 'wx' });
    // cwd + a plain file name keeps the filter argument free of path escaping.
    await runner(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', jpegPath,
      '-vf', `lut3d=file=${cube}:interp=tetrahedral`, '-frames:v', '1', '-qmin', '1', '-q:v', '1', output,
    ], { cwd: directory, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 5 * 60_000 });
    const result = await stat(output);
    if (!result.isFile() || result.size === 0) throw new Error('ffmpeg produced an empty graded image');
    await rename(output, jpegPath);
    return true;
  } catch (error) {
    throw new CameraLookError(`顏色分級失敗：${error.stderr?.trim() || error.message}`);
  } finally {
    await Promise.allSettled([rm(path.join(directory, cube), { force: true }), rm(output, { force: true })]);
  }
}

function isIdentity(matrix) {
  return matrix.every((value, index) => Math.abs(value - IDENTITY3[index]) < 1e-6);
}

/** Profile data for the browser: JSON header (length-prefixed) + LookTable floats. */
export function encodeProfileData(profile, { exposureOffset = 0, calibration = [1, 1, 1] } = {}) {
  const table = profile.lookTable;
  const header = Buffer.from(JSON.stringify({
    baselineExposureOffset: profile.baselineExposureOffset,
    exposureOffset,
    calibration,
    toneCurve: profile.toneCurve ? [...profile.toneCurve] : null,
    colorMatrix1: profile.colorMatrix1,
    colorMatrix2: profile.colorMatrix2,
    forwardMatrix: profile.forwardMatrix,
    illuminant1: profile.illuminant1,
    illuminant2: profile.illuminant2,
    lookTable: table ? {
      hueDivisions: table.hueDivisions,
      satDivisions: table.satDivisions,
      valDivisions: table.valDivisions,
      srgbEncoded: table.srgbEncoded,
    } : null,
  }));
  const padding = (4 - ((4 + header.length) % 4)) % 4;
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(header.length + padding);
  const floats = table ? Buffer.from(table.data.buffer, table.data.byteOffset, table.data.byteLength) : Buffer.alloc(0);
  return Buffer.concat([prefix, header, Buffer.alloc(padding, 0x20), floats]);
}

/** Parses and memoises DCPs per camera model and profile. */
export class CameraLookCatalog {
  constructor({
    resolveDcpPath, readDcp, exposureOffsetFor = () => 0, calibrationFor = neutralCalibration,
    ffmpegPath = '/opt/homebrew/bin/ffmpeg', runner,
  }) {
    this.ffmpegPath = ffmpegPath;
    this.runner = runner;
    this.resolveDcpPath = resolveDcpPath;
    this.readDcp = readDcp;
    this.exposureOffsetFor = exposureOffsetFor;
    this.calibrationFor = calibrationFor;
    this.cache = new Map();
  }

  async profile(model, profileName) {
    const key = `${model}\u0000${profileName}`;
    if (!this.cache.has(key)) {
      const work = (async () => {
        const buffer = await this.readDcp(await this.resolveDcpPath(model, profileName));
        const parsed = parseDcp(buffer);
        if (parsed.hasHueSatMap) throw new CameraLookError(`${model} 的 ${profileName} 含 HueSatMap，尚不支援`);
        if (!parsed.colorMatrix1) throw new CameraLookError(`${model} 的 ${profileName} 缺少 ColorMatrix`);
        return { ...parsed, buffer };
      })();
      this.cache.set(key, work);
      work.catch(() => this.cache.delete(key));
    }
    return this.cache.get(key);
  }

  async profileData(model, profileName) {
    return encodeProfileData(await this.profile(model, profileName), {
      exposureOffset: this.exposureOffsetFor(model),
      calibration: this.calibrationFor(model),
    });
  }

  /**
   * The camera's as-shot white balance as Temperature/Tint under `profileName`
   * (the same scale a custom white balance uses), or null when the RAW has no
   * white balance data. Lets a style's white balance be blended by strength.
   */
  async asShotWhiteBalance(metadata, profileName) {
    const asShotNeutral = neutralFromLevels(metadata?.WB_RGGBLevels);
    if (!asShotNeutral) return null;
    const profile = await this.profile(metadata.Model, profileName);
    const wb = whiteBalance({
      color: profile,
      asShotNeutral,
      calibration: neutralCalibrationFor(metadata, this.calibrationFor(metadata.Model)),
      mode: 'asShot',
      temperature: null,
      tint: null,
    });
    return Number.isFinite(wb?.temperature) ? { temperature: wb.temperature, tint: wb.tint ?? 0 } : null;
  }

  /**
   * RawTherapee PP3 text (and temporary files to delete afterwards) applying
   * the recipe's white balance and colour adjustments for one render.
   */
  async renderLayer(recipe, metadata, { directory, token, toneP99 } = {}) {
    const profile = await this.profile(metadata.Model, recipe.profile);
    const sections = [];
    const files = [];
    if (recipe.whiteBalance === 'custom') {
      const asShotNeutral = neutralFromLevels(metadata.WB_RGGBLevels);
      if (!asShotNeutral) throw new CameraLookError('這張 RAW 沒有相機白平衡資料，無法自訂白平衡');
      const { matrix } = whiteBalance({
        color: profile,
        asShotNeutral,
        calibration: neutralCalibrationFor(metadata, this.calibrationFor(metadata.Model)),
        mode: 'custom',
        temperature: recipe.temperature,
        tint: recipe.tint,
      });
      if (!isIdentity(matrix)) {
        // RawTherapee's channel mixer works in per-mille on linear working
        // (ProPhoto) RGB before the DCP look, at the same point as exposure.
        const row = (index) => matrix.slice(index * 3, index * 3 + 3).map((value) => Math.round(value * 1000)).join(';');
        sections.push(`[Channel Mixer]\nEnabled=true\nRed=${row(0)}\nGreen=${row(1)}\nBlue=${row(2)}\n`);
      }
    }
    const adjustments = colorAdjustments(recipe);
    // toneP99: the photo's display p99 before tone, so Whites adapts like Lightroom (D-068).
    const tone = { ...toneAdjustments(recipe), p99: toneP99 };
    if (hasColorAdjustments(adjustments) || hasToneAdjustments(tone)) {
      const dcpPath = path.join(directory, `.${token}.dcp`);
      await writeFile(dcpPath, dcpWithTables(profile.buffer, profile, {
        lookTable: hasColorAdjustments(adjustments) ? composeLookTable(profile.lookTable, adjustments) : null,
        toneCurve: hasToneAdjustments(tone) ? composeToneCurve(profile.toneCurve, tone) : null,
      }));
      files.push(dcpPath);
      sections.push(`[Color Management]\nInputProfile=file:${dcpPath}\n`);
    }
    // Color Grading is applied to RawTherapee's JPEG afterwards (see gradeJpeg).
    const layer = { pp3: sections.length ? `\n${sections.join('\n')}` : '', files };
    if (colorGradeFromRecipe(recipe)) {
      layer.finish = (jpegPath) => gradeJpeg(jpegPath, recipe, {
        ffmpegPath: this.ffmpegPath, ...(this.runner ? { runner: this.runner } : {}),
      });
    }
    return layer;
  }
}
