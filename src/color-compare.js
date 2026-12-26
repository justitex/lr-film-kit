// Block-averaged colour comparison between a Lightroom reference export and
// an LR film render: CIEDE2000 per cell, plus signed lightness / chroma / hue
// errors per HSL colour band so a calibration knows which way to move.
// Images are averaged in linear light, which also hides sharpening and
// noise-reduction differences that are not part of colour calibration.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HSL_COLORS, hslWeights, srgbDecode } from '../public/color-pipeline.js';

const execFileAsync = promisify(execFile);
const SUBSAMPLE = 4;
// OKLab chroma below this counts as neutral (grey) for band statistics.
export const NEUTRAL_CHROMA = 0.03;
const CLIPPED = 0.995;

const SRGB_TO_XYZ_D65 = [
  0.4123908, 0.3575843, 0.1804808,
  0.2126390, 0.7151687, 0.0721923,
  0.0193308, 0.1191948, 0.9505322,
];
// Reference white = the matrix applied to sRGB white, so (1, 1, 1) is exactly neutral.
const D65 = [0, 3, 6].map((row) => SRGB_TO_XYZ_D65[row] + SRGB_TO_XYZ_D65[row + 1] + SRGB_TO_XYZ_D65[row + 2]);

function labF(t) {
  return t > 216 / 24389 ? Math.cbrt(t) : (t * 24389 / 27 + 16) / 116;
}

/** CIELAB (D65) of a linear sRGB triple. */
export function linearSrgbToLab([r, g, b]) {
  const m = SRGB_TO_XYZ_D65;
  const x = labF((m[0] * r + m[1] * g + m[2] * b) / D65[0]);
  const y = labF((m[3] * r + m[4] * g + m[5] * b) / D65[1]);
  const z = labF((m[6] * r + m[7] * g + m[8] * b) / D65[2]);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** OKLab of a linear sRGB triple. */
export function linearSrgbToOklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

const toDegrees = (radians) => (radians * 180) / Math.PI;
const toRadians = (degrees) => (degrees * Math.PI) / 180;

/** CIEDE2000 colour difference (kL = kC = kH = 1). */
export function deltaE2000([L1, a1, b1], [L2, a2, b2]) {
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const meanC7 = ((C1 + C2) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(meanC7 / (meanC7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = C1p === 0 ? 0 : (toDegrees(Math.atan2(b1, a1p)) + 360) % 360;
  const h2p = C2p === 0 ? 0 : (toDegrees(Math.atan2(b2, a2p)) + 360) % 360;
  const dL = L2 - L1;
  const dC = C2p - C1p;
  let dh = 0;
  if (C1p * C2p !== 0) {
    dh = h2p - h1p;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(toRadians(dh / 2));
  const meanL = (L1 + L2) / 2;
  const meanCp = (C1p + C2p) / 2;
  let meanH = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) meanH /= 2;
    else meanH = h1p + h2p < 360 ? (meanH + 360) / 2 : (meanH - 360) / 2;
  }
  const T = 1 - 0.17 * Math.cos(toRadians(meanH - 30)) + 0.24 * Math.cos(toRadians(2 * meanH))
    + 0.32 * Math.cos(toRadians(3 * meanH + 6)) - 0.20 * Math.cos(toRadians(4 * meanH - 63));
  const dTheta = 30 * Math.exp(-(((meanH - 275) / 25) ** 2));
  const meanCp7 = meanCp ** 7;
  const RC = 2 * Math.sqrt(meanCp7 / (meanCp7 + 25 ** 7));
  const SL = 1 + (0.015 * (meanL - 50) ** 2) / Math.sqrt(20 + (meanL - 50) ** 2);
  const SC = 1 + 0.045 * meanCp;
  const SH = 1 + 0.015 * meanCp * T;
  const RT = -Math.sin(toRadians(2 * dTheta)) * RC;
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

export async function imageSize(file, { ffprobePath = '/opt/homebrew/bin/ffprobe' } = {}) {
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file,
  ]);
  const [width, height] = stdout.trim().split(',').map(Number);
  if (!(width > 0 && height > 0)) throw new Error(`Cannot read image size: ${file}`);
  return { width, height };
}

/**
 * Linear-light cell means of an image ({ cols, rows, cells: Float64Array rgb },
 * plus `clipped` flags for cells containing encoded values at the ceiling).
 */
export async function decodeGrid(file, { cols, rows, ffmpegPath = '/opt/homebrew/bin/ffmpeg' }) {
  const width = cols * SUBSAMPLE;
  const height = rows * SUBSAMPLE;
  const { stdout } = await execFileAsync(ffmpegPath, [
    '-v', 'error', '-i', file, '-frames:v', '1',
    '-vf', `scale=${width}:${height}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-',
  ], { encoding: 'buffer', maxBuffer: width * height * 6 + 1024 });
  if (stdout.length !== width * height * 6) throw new Error(`Unexpected decode size for ${file}`);
  return gridFromRgb48(stdout, { cols, rows });
}

export function gridFromRgb48(buffer, { cols, rows }) {
  const width = cols * SUBSAMPLE;
  const cells = new Float64Array(cols * rows * 3);
  const clipped = new Uint8Array(cols * rows);
  for (let y = 0; y < rows * SUBSAMPLE; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cell = Math.floor(y / SUBSAMPLE) * cols + Math.floor(x / SUBSAMPLE);
      for (let channel = 0; channel < 3; channel += 1) {
        const encoded = buffer.readUInt16LE(((y * width + x) * 3 + channel) * 2) / 65535;
        if (encoded >= CLIPPED) clipped[cell] = 1;
        cells[cell * 3 + channel] += srgbDecode(encoded);
      }
    }
  }
  const area = SUBSAMPLE * SUBSAMPLE;
  for (let index = 0; index < cells.length; index += 1) cells[index] /= area;
  return { cols, rows, cells, clipped };
}

const cellRgb = (grid, index) => [grid.cells[index * 3], grid.cells[index * 3 + 1], grid.cells[index * 3 + 2]];

/** Index of the HSL band a linear sRGB colour belongs to, or -1 for neutral. */
export function colorBand(rgb) {
  const [, a, b] = linearSrgbToOklab(rgb);
  if (Math.hypot(a, b) < NEUTRAL_CHROMA) return -1;
  const weights = hslWeights((toDegrees(Math.atan2(b, a)) + 360) % 360);
  return weights.indexOf(Math.max(...weights));
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));

function signedHue(from, to) {
  let difference = to - from;
  if (difference > 180) difference -= 360;
  if (difference < -180) difference += 360;
  return difference;
}

/**
 * Compares an LR film render (`ours`) with the Lightroom reference (`lightroom`).
 * With the two base renders, also measures how far each side moved from its
 * base ("effect"), overall and within `targetBand`, so slider strength can be
 * fitted separately from colour accuracy. Cells are binned by the Lightroom
 * base colour (or the reference itself without a base).
 */
export function compareGrids(lightroom, ours, { lightroomBase = null, oursBase = null, targetBand = null } = {}) {
  const count = lightroom.cols * lightroom.rows;
  for (const grid of [ours, lightroomBase, oursBase]) {
    if (grid && grid.cols * grid.rows !== count) throw new Error('Grids differ in size');
  }
  const errors = [];
  const rgbErrors = [];
  const effects = { lightroom: [], ours: [], targetLightroom: [], targetOurs: [] };
  const bands = Array.from({ length: HSL_COLORS.length + 1 }, () => ({ errors: [], dL: [], dC: [], dh: [] }));
  let clipped = 0;
  for (let index = 0; index < count; index += 1) {
    if (lightroom.clipped[index] || ours.clipped[index] || lightroomBase?.clipped[index]) {
      clipped += 1;
      continue;
    }
    const reference = cellRgb(lightroom, index);
    const rendered = cellRgb(ours, index);
    const referenceLab = linearSrgbToLab(reference);
    const renderedLab = linearSrgbToLab(rendered);
    const error = deltaE2000(referenceLab, renderedLab);
    errors.push(error);
    rgbErrors.push(mean(reference.map((value, channel) => (
      Math.abs(srgbEncodeSafe(value) - srgbEncodeSafe(rendered[channel])) * 255))));
    const band = colorBand(lightroomBase ? cellRgb(lightroomBase, index) : reference);
    const slot = bands[band + 1];
    const referenceChroma = Math.hypot(referenceLab[1], referenceLab[2]);
    const renderedChroma = Math.hypot(renderedLab[1], renderedLab[2]);
    slot.errors.push(error);
    slot.dL.push(renderedLab[0] - referenceLab[0]);
    slot.dC.push(renderedChroma - referenceChroma);
    if (referenceChroma > 5 && renderedChroma > 5) {
      slot.dh.push(signedHue(
        toDegrees(Math.atan2(referenceLab[2], referenceLab[1])),
        toDegrees(Math.atan2(renderedLab[2], renderedLab[1])),
      ));
    }
    if (lightroomBase && oursBase) {
      const lightroomEffect = deltaE2000(linearSrgbToLab(cellRgb(lightroomBase, index)), referenceLab);
      const oursEffect = deltaE2000(linearSrgbToLab(cellRgb(oursBase, index)), renderedLab);
      effects.lightroom.push(lightroomEffect);
      effects.ours.push(oursEffect);
      if (targetBand !== null && band === targetBand) {
        effects.targetLightroom.push(lightroomEffect);
        effects.targetOurs.push(oursEffect);
      }
    }
  }
  const ratio = (numerator, denominator) => (numerator !== null && denominator > 0.5 ? numerator / denominator : null);
  const effectLightroom = mean(effects.lightroom);
  const effectOurs = mean(effects.ours);
  const targetLightroom = mean(effects.targetLightroom);
  const targetOurs = mean(effects.targetOurs);
  return {
    cells: errors.length,
    clipped,
    deltaE: round(mean(errors)),
    deltaE95: round(percentile(errors, 0.95)),
    rgbDiff: round(mean(rgbErrors)),
    effect: lightroomBase && oursBase ? {
      lightroom: round(effectLightroom),
      ours: round(effectOurs),
      ratio: round(ratio(effectOurs, effectLightroom)),
      targetCells: effects.targetLightroom.length,
      targetLightroom: round(targetLightroom),
      targetOurs: round(targetOurs),
      targetRatio: round(ratio(targetOurs, targetLightroom)),
    } : null,
    bands: bands.map((slot, index) => ({
      band: index === 0 ? 'neutral' : HSL_COLORS[index - 1],
      cells: slot.errors.length,
      deltaE: round(mean(slot.errors)),
      dL: round(mean(slot.dL)),
      dC: round(mean(slot.dC)),
      dh: round(mean(slot.dh), 1),
    })).filter((slot) => slot.cells > 0),
  };
}

function srgbEncodeSafe(value) {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
}
