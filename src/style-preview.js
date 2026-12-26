// Style preview on an ordinary image (e.g. a frame of a colour-grading tutorial).
//
// RAW renders bake a style into the camera DCP for RawTherapee. A JPEG has no
// camera profile and no as-shot white balance, so here the same colour maths
// from public/color-pipeline.js — exposure, Lightroom-like Basic-panel tone,
// Saturation/Vibrance/HSL — is applied directly to the pixels:
//
//   sRGB → linear ProPhoto → exposure → colour adjustments → tone → sRGB
//
// (the order of the RAW path: exposure, then the DCP look table, then its tone
// curve). Camera profile and white balance need RAW data and are reported as
// skipped. The transform is sampled into a 33³ LUT and interpolated, so a
// 1280 px frame renders in well under a second.

import { spawn } from 'node:child_process';
import {
  adjustColor, apply3, colorGradeFromRecipe, gradeLinearSrgb, hasColorAdjustments, hasToneAdjustments, invert3, PROPHOTO_TO_SRGB,
  srgbDecode, srgbEncode, toneMap,
} from '../public/color-pipeline.js';
import { normalizeStyleSettings } from '../public/style-merge.js';

const SRGB_TO_PROPHOTO = invert3(PROPHOTO_TO_SRGB);
const LUT_SIZE = 33;
export const MAX_PREVIEW_SIDE = 1600;
export const MAX_PREVIEW_INPUT_BYTES = 12 * 1024 * 1024;

export class StylePreviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StylePreviewError';
  }
}

function adjustmentsOf(settings) {
  return {
    exposure: Number(settings.exposure ?? 0),
    tone: {
      contrast: Number(settings.toneContrast ?? 0),
      highlights: Number(settings.highlights ?? 0),
      shadows: Number(settings.shadows ?? 0),
      whites: Number(settings.whites ?? 0),
      blacks: Number(settings.blacks ?? 0),
    },
    color: {
      saturation: Number(settings.saturation ?? 0),
      vibrance: Number(settings.vibrance ?? 0),
      hue: (settings.hslHue ?? []).map((v) => v ?? 0).concat(new Array(8).fill(0)).slice(0, 8),
      hslSaturation: (settings.hslSaturation ?? []).map((v) => v ?? 0).concat(new Array(8).fill(0)).slice(0, 8),
      luminance: (settings.hslLuminance ?? []).map((v) => v ?? 0).concat(new Array(8).fill(0)).slice(0, 8),
    },
    grade: colorGradeFromRecipe(settings),
  };
}

/** Settings of a style that cannot be shown on a non-RAW image. */
export function skippedOnImage(settings) {
  const skipped = [];
  if (settings.profile) skipped.push('profile');
  if (settings.whiteBalance) skipped.push('whiteBalance');
  return skipped;
}

/** Encoded sRGB (0–1) → encoded sRGB with the style applied. */
export function styleColorTransform(settings) {
  const { exposure, tone, color, grade } = adjustmentsOf(normalizeStyleSettings(settings));
  const gain = 2 ** exposure;
  const withColor = hasColorAdjustments(color);
  const withTone = hasToneAdjustments(tone);
  return (r, g, b) => {
    let rgb = apply3(SRGB_TO_PROPHOTO, [srgbDecode(r), srgbDecode(g), srgbDecode(b)]).map((v) => Math.max(0, v * gain));
    if (withColor) rgb = adjustColor(rgb, color);
    if (withTone) rgb = rgb.map((v) => srgbDecode(toneMap(srgbEncode(Math.min(1, v)), tone)));
    // Color Grading last, on the display colour, as in the RAW renders.
    return gradeLinearSrgb(apply3(PROPHOTO_TO_SRGB, rgb), grade).map((v) => Math.min(1, Math.max(0, srgbEncode(Math.max(0, v)))));
  };
}

function buildLut(transform) {
  const n = LUT_SIZE;
  const lut = new Float32Array(n * n * n * 3);
  let index = 0;
  for (let b = 0; b < n; b += 1) {
    for (let g = 0; g < n; g += 1) {
      for (let r = 0; r < n; r += 1) {
        const out = transform(r / (n - 1), g / (n - 1), b / (n - 1));
        lut[index++] = out[0];
        lut[index++] = out[1];
        lut[index++] = out[2];
      }
    }
  }
  return lut;
}

/** Apply a style to packed 8-bit RGB pixels (returns a new buffer). */
export function applyStyleToPixels(rgb, settings) {
  const n = LUT_SIZE;
  const lut = buildLut(styleColorTransform(settings));
  const out = new Uint8Array(rgb.length);
  const scale = (n - 1) / 255;
  const at = (r, g, b, c) => lut[((b * n + g) * n + r) * 3 + c];
  for (let i = 0; i < rgb.length; i += 3) {
    const fr = rgb[i] * scale; const fg = rgb[i + 1] * scale; const fb = rgb[i + 2] * scale;
    const r0 = Math.min(n - 2, Math.floor(fr)); const g0 = Math.min(n - 2, Math.floor(fg)); const b0 = Math.min(n - 2, Math.floor(fb));
    const dr = fr - r0; const dg = fg - g0; const db = fb - b0;
    for (let c = 0; c < 3; c += 1) {
      const c00 = at(r0, g0, b0, c) * (1 - dr) + at(r0 + 1, g0, b0, c) * dr;
      const c10 = at(r0, g0 + 1, b0, c) * (1 - dr) + at(r0 + 1, g0 + 1, b0, c) * dr;
      const c01 = at(r0, g0, b0 + 1, c) * (1 - dr) + at(r0 + 1, g0, b0 + 1, c) * dr;
      const c11 = at(r0, g0 + 1, b0 + 1, c) * (1 - dr) + at(r0 + 1, g0 + 1, b0 + 1, c) * dr;
      const value = (c00 * (1 - dg) + c10 * dg) * (1 - db) + (c01 * (1 - dg) + c11 * dg) * db;
      out[i + c] = Math.round(Math.min(1, Math.max(0, value)) * 255);
    }
  }
  return out;
}

function run(executable, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0
      ? resolve(Buffer.concat(chunks))
      : reject(new StylePreviewError(`Image could not be processed (${stderr.trim().split('\n').pop() || code})`))));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Parse a binary PPM (P6, maxval 255) into { width, height, pixels }. */
export function parsePpm(buffer) {
  const header = [];
  let offset = 0;
  while (header.length < 4) {
    while (offset < buffer.length && /\s/u.test(String.fromCharCode(buffer[offset]))) offset += 1;
    if (buffer[offset] === 0x23) { // comment
      while (offset < buffer.length && buffer[offset] !== 0x0a) offset += 1;
      continue;
    }
    const start = offset;
    while (offset < buffer.length && !/\s/u.test(String.fromCharCode(buffer[offset]))) offset += 1;
    header.push(buffer.subarray(start, offset).toString('latin1'));
  }
  offset += 1;
  const [magic, width, height, maxval] = [header[0], Number(header[1]), Number(header[2]), Number(header[3])];
  if (magic !== 'P6' || maxval !== 255 || !(width > 0) || !(height > 0)) throw new StylePreviewError('Unsupported image');
  const pixels = buffer.subarray(offset, offset + width * height * 3);
  if (pixels.length !== width * height * 3) throw new StylePreviewError('Truncated image');
  return { width, height, pixels };
}

/**
 * Render a style onto an image (JPEG/PNG/WebP bytes). Returns a JPEG no larger
 * than MAX_PREVIEW_SIDE and the style settings that could not be shown.
 */
export async function renderStylePreview(image, settings, { ffmpegPath }) {
  if (!Buffer.isBuffer(image) || image.length === 0) throw new StylePreviewError('Image is required');
  if (image.length > MAX_PREVIEW_INPUT_BYTES) throw new StylePreviewError('Image must not exceed 12 MiB');
  const normalized = normalizeStyleSettings(settings);
  const fit = `scale='min(${MAX_PREVIEW_SIDE},iw)':'min(${MAX_PREVIEW_SIDE},ih)':force_original_aspect_ratio=decrease`;
  const ppm = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-frames:v', '1',
    '-vf', `${fit},format=rgb24`, '-c:v', 'ppm', '-f', 'image2pipe', 'pipe:1'], image);
  const { width, height, pixels } = parsePpm(ppm);
  const styled = applyStyleToPixels(pixels, normalized);
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'latin1');
  const jpeg = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'ppm',
    '-i', 'pipe:0', '-frames:v', '1', '-q:v', '2', '-pix_fmt', 'yuvj444p', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1'],
  Buffer.concat([header, Buffer.from(styled.buffer, styled.byteOffset, styled.byteLength)]));
  return { jpeg, width, height, skipped: skippedOnImage(normalized) };
}
